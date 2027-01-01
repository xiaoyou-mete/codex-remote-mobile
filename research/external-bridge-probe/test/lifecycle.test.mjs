import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const probe = new URL('../server.mjs', import.meta.url).pathname;
const panelUri = 'ui://codex-lan-companion-external-probe/panel';
const pidAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
async function waitFor(check, timeout = 8000, interval = 100) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(interval);
  }
  throw new Error('Timed out waiting for condition');
}
async function start(t) {
  const runtime = mkdtempSync(join(tmpdir(), 'codex-external-bridge-'));
  const child = spawn(process.execPath, [probe], {
    env: {
      ...process.env,
      CODEX_EXTERNAL_BRIDGE_RUNTIME: runtime,
      CODEX_EXTERNAL_BRIDGE_TRANSPORT: 'ipc',
      CODEX_EXTERNAL_BRIDGE_HEARTBEAT_TIMEOUT_MS: '3000',
      CODEX_LAN_CONFIG: join(runtime, 'missing.json'),
      CODEX_LAN_HOST: '127.0.0.1',
      CODEX_LAN_PORT: '0',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  const pending = new Map();
  let next = 0;
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const job = pending.get(message.id);
      if (!job) continue;
      pending.delete(message.id);
      job(message);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const rpc = (method, params = {}) => new Promise((resolve) => {
    const id = ++next;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, arguments_ = {}) => {
    const response = await rpc('tools/call', { name, arguments: arguments_ });
    if (response.error) throw Object.assign(Error(response.error.message), { code: response.error.code });
    return response.result.structuredContent;
  };
  await rpc('initialize', { protocolVersion: '2026-01-26', capabilities: {} });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const close = async (force = false) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    if (force) child.kill('SIGKILL'); else child.stdin.end();
    await Promise.race([exited, delay(8000).then(() => child.kill('SIGKILL'))]);
  };
  t.after(async () => {
    await close();
    rmSync(runtime, { recursive: true, force: true });
  });
  return { child, runtime, rpc, call, close, stderr: () => stderr };
}

test('external Bridge is launched once and MCP App exposes the pairing panel', async (t) => {
  const app = await start(t);
  const listed = (await app.rpc('tools/list')).result.tools;
  const names = listed.map((tool) => tool.name);
  assert.ok(names.includes('lan_bridge_restart'));
  assert.ok(names.includes('lan_bridge_exit'));
  assert.deepEqual(listed.find((tool) => tool.name === 'lan_companion_panel')._meta.ui.visibility, ['app']);
  const resource = (await app.rpc('resources/read', { uri: panelUri })).result.contents[0];
  assert.match(resource.text, /MCP Apps standard bridge/);
  assert.match(resource.text, /重启 Bridge/);
  assert.match(resource.text, /生成配对二维码/);

  const results = await Promise.all(Array.from({ length: 8 }, () => app.call('lan_status')));
  const pids = new Set(results.map((value) => value.bridge.pid));
  assert.equal(pids.size, 1, 'concurrent ensure calls use one Bridge process');
  assert.equal(results[0].bridge.running, true);
  assert.equal(results[0].bridge.leases, undefined, 'lease count remains a Bridge-internal detail');
  const state = JSON.parse(readFileSync(join(app.runtime, 'bridge.json'), 'utf8'));
  assert.equal(state.pid, results[0].bridge.pid);
  assert.equal(pidAlive(state.pid), true);
});

test('Bridge crash is restarted while the MCP lease is alive', async (t) => {
  const app = await start(t);
  const first = await app.call('lan_status');
  const oldPid = first.bridge.pid;
  process.kill(oldPid, 'SIGKILL');
  const next = await waitFor(async () => {
    try {
      const state = JSON.parse(readFileSync(join(app.runtime, 'bridge.json'), 'utf8'));
      return state.pid !== oldPid && pidAlive(state.pid) ? state : false;
    } catch { return false; }
  }, 9000, 150);
  assert.notEqual(next.pid, oldPid);
  const current = await app.call('lan_status');
  assert.equal(current.bridge.pid, next.pid);
  assert.equal(current.bridge.running, true);
});

test('explicit exit stops the Bridge and restart is idempotent', async (t) => {
  const app = await start(t);
  const first = await app.call('lan_status');
  await app.call('lan_bridge_exit');
  await waitFor(() => !pidAlive(first.bridge.pid), 5000, 100);
  const stopped = await app.call('lan_status');
  assert.equal(stopped.bridge.running, false);
  assert.equal(stopped.bridge.pid, null);
  const restarted = await app.call('lan_bridge_restart');
  assert.equal(restarted.bridge.running, true);
  assert.notEqual(restarted.bridge.pid, first.bridge.pid);
});

test('Bridge exits after Codex heartbeat disappears', async (t) => {
  const app = await start(t);
  const first = await app.call('lan_status');
  const pid = first.bridge.pid;
  await app.close(true);
  await waitFor(() => !pidAlive(pid), 7000, 150);
  assert.equal(pidAlive(pid), false);
  t.after(() => rmSync(app.runtime, { recursive: true, force: true }));
});
