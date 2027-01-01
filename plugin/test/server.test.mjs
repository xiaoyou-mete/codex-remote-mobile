// End to end over stdio: the real MCP server, its detached Bridge and a fake
// Codex App Server. The fake `codex` script only needs to be executable.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

const plugin = new URL('../plugins/codex-lan-companion/', import.meta.url).pathname;
const fakeApp = new URL('./fixtures/fake-app-server.mjs', import.meta.url).pathname;
const digestOf = (secret) => createHash('sha256').update(secret).digest('hex');
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(check, timeout, interval = 100) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(interval);
  }
  throw new Error('Timed out waiting for condition');
}

async function start(t, { configFile, codex }) {
  const runtime = mkdtempSync(join(tmpdir(), 'lan-bridge-'));
  const child = spawn(process.execPath, [plugin + 'server.mjs'], {
    env: {
      ...process.env,
      CODEX_LAN_CONFIG: configFile,
      CODEX_LAN_CODEX: codex,
      CODEX_LAN_HOST: '127.0.0.1',
      CODEX_LAN_PORT: '0',
      CODEX_LAN_CWD: tmpdir(),
      CODEX_LAN_BRIDGE_RUNTIME: runtime,
      CODEX_LAN_DESKTOP_BRIDGE_DIR: join(runtime, 'no-desktop-bridge'),
      CODEX_LAN_BRIDGE_TRANSPORT: 'ipc',
      CODEX_LAN_BRIDGE_HEARTBEAT_TIMEOUT_MS: '1500',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  const pending = new Map();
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
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  let next = 0;
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = ++next;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const call = async (name, args) => {
    const response = await rpc('tools/call', { name, arguments: args });
    return response.error ? response.error : response.result;
  };
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
      await exited;
      clearTimeout(timer);
    }
  };
  const bridgePid = () => {
    try {
      return JSON.parse(readFileSync(join(runtime, 'bridge.json'), 'utf8')).pid;
    } catch {
      return null;
    }
  };
  t.after(async () => {
    await close();
    // The Bridge exits on lease expiry; make sure it is gone before cleanup.
    try {
      await waitFor(() => !pidAlive(bridgePid()), 6000);
    } catch {}
    const pid = bridgePid();
    if (pid && pidAlive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(runtime, { recursive: true, force: true });
  });
  return { child, runtime, bridgePid, rpc, call, close, stderr: () => stderr };
}

test('the plugin serves two panels and keeps management tools out of the model list', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-plugin-'));
  const server = await start(t, { configFile: join(dir, 'missing.json'), codex: dir });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  assert.equal((await server.rpc('tools/list', {})).error.code, -32002, 'requests before initialize are refused');
  const initialized = await server.rpc('initialize', { protocolVersion: '2026-01-26', capabilities: {} });
  assert.equal(initialized.result.protocolVersion, '2026-01-26');
  server.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const { tools } = (await server.rpc('tools/list', {})).result;
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  assert.deepEqual(
    tools.filter((tool) => tool._meta?.['openai/ui']?.entrypoints).map((tool) => tool.name).sort(),
    ['lan_companion_panel', 'lan_companion_thread'],
  );
  // Every tool is app-only: the host must leave all of them out of the model's list.
  for (const tool of tools) assert.deepEqual(tool._meta.ui.visibility, ['app'], tool.name);
  assert.deepEqual(byName.lan_companion_panel._meta['openai/ui'].entrypoints, [{ type: 'global' }]);
  assert.deepEqual(byName.lan_companion_thread._meta['openai/ui'].entrypoints, [{ type: 'thread' }]);
  assert.equal(byName.lan_companion_panel._meta.ui.resourceUri, 'ui://codex-lan-companion/panel');

  const { resources } = (await server.rpc('resources/list', {})).result;
  assert.deepEqual(
    resources.map((r) => r.mimeType),
    ['text/html;profile=mcp-app', 'text/html;profile=mcp-app'],
  );
  for (const uri of ['ui://codex-lan-companion/panel', 'ui://codex-lan-companion/thread']) {
    const { result } = await server.rpc('resources/read', { uri });
    const [content] = result.contents;
    assert.equal(content.uri, uri);
    assert.match(content.text, /<html lang="zh-CN" data-view="(panel|thread)">/);
    assert.doesNotMatch(content.text, /__VIEW__|<!--__QRCODE__-->/);
    assert.match(content.text, /window\.__lanQrcode = QRCode/);
    assert.doesNotMatch(content.text, /https?:\/\/[^"'\s)]+\.(js|css)/, 'no external scripts');
  }
  assert.equal((await server.rpc('resources/read', { uri: 'ui://other' })).error.code, -32602);

  // Entry points take no arguments and return no data.
  const opened = await server.call('lan_companion_panel', {});
  assert.deepEqual(opened.structuredContent, { opened: true });
  assert.equal((await server.call('lan_companion_panel', { threadId: 'x' })).code, -32602);
  assert.equal((await server.call('not_a_tool', {})).code, -32602);
  assert.equal((await server.rpc('no/such/method', {})).error.code, -32601);

  // Without a usable config the panel reports why instead of failing.
  const status = await server.call('lan_status', {});
  assert.equal(status.structuredContent.running, false);
  assert.equal(status.structuredContent.mode, 'loopback');
  assert.equal(status.structuredContent.cwd, tmpdir());
  const blocked = await server.call('lan_gateway_start', {});
  assert.equal(blocked.isError, true);
  assert.equal(blocked.structuredContent.error, 'CODEX_NOT_FOUND');
});

test('a phone pairs, follows a task and approves a command; closing the plugin ends everything', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-plugin-'));
  const codex = join(dir, 'fake-codex');
  writeFileSync(codex, `#!/bin/sh\nexec "${process.execPath}" "${fakeApp}" "$@"\n`);
  chmodSync(codex, 0o755);
  const config = join(dir, 'companion.json');
  writeFileSync(config, JSON.stringify({ codex, cwd: dir }));
  const server = await start(t, { configFile: config, codex });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await server.rpc('initialize', { protocolVersion: '2026-01-26', capabilities: {} });
  server.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  const started = (await server.call('lan_gateway_start', {})).structuredContent;
  assert.equal(started.running, true);
  assert.equal(started.appServer, true);
  assert.equal(started.codexFound, true);
  const origin = started.origin;

  // Tasks need an explicit workspace chosen on the Mac.
  const task = (await server.call('lan_thread_create', { title: '整理项目文档' })).structuredContent;
  assert.match(task.id, /^t-/);
  assert.equal(task.title, '整理项目文档');
  assert.equal((await server.call('lan_thread_create', { title: '   ' })).structuredContent.error, 'INVALID_TITLE');
  const listed = (await server.call('lan_threads', {})).structuredContent;
  assert.equal(listed[0].id, task.id);
  assert.equal(listed[0].status.type, 'idle');

  // The panel only ever hands over digests of the pairing link and code.
  const secret = randomBytes(32).toString('base64url');
  const digest = digestOf(secret);
  const pairCode = '135790';
  const codeDigest = digestOf(pairCode);
  assert.equal(
    (
      await server.call('lan_pairing_create', { digest, codeDigest, threadId: 'missing' })
    ).structuredContent.error,
    'THREAD_NOT_FOUND',
  );
  const ticket = (await server.call('lan_pairing_create', { digest, codeDigest })).structuredContent;
  assert.ok(ticket.expiry > Date.now());
  assert.ok(ticket.codeExpiry > ticket.expiry, 'the code outlives the QR link');
  assert.equal(
    (await server.call('lan_pairing_create', { digest: 'abc', codeDigest })).structuredContent.error,
    'INVALID_DIGEST',
  );
  assert.equal(
    (await server.call('lan_pairing_create', { digest, codeDigest: 'abc' })).structuredContent.error,
    'INVALID_DIGEST',
  );

  const pairPost = async (payload) => {
    const response = await fetch(origin + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin, 'User-Agent': 'iPhone Safari/605' },
      body: JSON.stringify(payload),
    });
    return { response, body: await response.json() };
  };
  // Scanning the link pairs directly; no desktop confirmation step.
  const granted = await pairPost({ ticket: secret });
  assert.equal(granted.response.status, 200);
  assert.equal(granted.body.ok, true);
  assert.match(granted.response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const cookie = granted.response.headers.get('set-cookie').split(';')[0];
  // A second phone can pair with the desktop code from another ticket.
  const codeTicket = randomBytes(32).toString('base64url');
  const codePair = (await server.call('lan_pairing_create', { digest: digestOf(codeTicket), codeDigest }))
    .structuredContent;
  assert.ok(codePair.codeExpiry > codePair.expiry, 'the code outlives the QR link');
  const codeGranted = await pairPost({ code: pairCode });
  assert.equal(codeGranted.response.status, 200);
  assert.equal((await server.call('lan_devices', {})).structuredContent.length, 2);

  const api = async (path, data) => {
    const response = await fetch(origin + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Origin: origin, Cookie: cookie },
      body: data && JSON.stringify(data),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await fetch(origin + '/api/threads')).status, 401);
  const page = await fetch(origin + '/');
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(await (await fetch(origin + '/app.js')).text(), /配对码/);
  const threads = await api('/api/threads');
  assert.equal(threads.body.data[0].id, task.id);
  assert.equal(threads.body.data[0].readOnly, undefined);

  // A streamed turn with a command approval that the phone resolves.
  const stream = await fetch(origin + '/api/events?threadId=' + task.id, {
    headers: { Cookie: cookie },
  });
  const reader = stream.body.getReader();
  assert.equal((await api('/api/threads/' + task.id + '/messages', { text: '请执行并审批' })).status, 202);
  let wire = '';
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !wire.includes('approval.pending')) {
    const { value, done } = await reader.read();
    if (done) break;
    wire += new TextDecoder().decode(value);
  }
  assert.match(wire, /event: ready/);
  assert.match(wire, /"type":"turn.started"/);
  assert.match(wire, /"type":"approval.pending"/);
  assert.match(wire, /"command":"\/usr\/bin\/true"/);
  const approvals = await api('/api/threads/' + task.id + '/approvals');
  const [card] = approvals.body.data;
  assert.deepEqual(card.decisions.sort(), ['accept', 'cancel', 'decline']);
  assert.equal((await api('/api/approvals/' + card.requestId, { decision: 'accept' })).status, 202);
  assert.equal((await api('/api/approvals/' + card.requestId, { decision: 'accept' })).status, 409);
  // The fake server finishes the turn once the command is approved.
  let settled = '';
  while (Date.now() < deadline + 8000 && !settled.includes('turn.completed')) {
    const { value, done } = await reader.read();
    if (done) break;
    settled += new TextDecoder().decode(value);
  }
  assert.match(settled, /"type":"approval.sent"/);
  assert.match(settled, /"type":"turn.completed"/);
  await reader.cancel();

  // Revoking a device ends its session while the gateway stays on.
  const devices = (await server.call('lan_devices', {})).structuredContent;
  for (const device of devices) await server.call('lan_device_revoke', { id: device.id });
  assert.deepEqual((await server.call('lan_devices', {})).structuredContent, []);
  assert.equal((await api('/api/threads')).status, 401);

  // Turning phone access off closes the listener and keeps the task itself.
  const stopped = (await server.call('lan_gateway_stop', {})).structuredContent;
  assert.equal(stopped.running, false);
  assert.equal(stopped.threads.length, 1);
  await assert.rejects(fetch(origin + '/api/health'));
  assert.equal(
    (await server.call('lan_pairing_create', { digest, codeDigest })).structuredContent.error,
    'GATEWAY_OFF',
  );

  // Closing the plugin's stdin releases the lease. The Bridge, gateway and
  // App Server end when the lease expires.
  const last = (await server.call('lan_status', {})).structuredContent;
  const bridgePid = last.bridge.pid;
  assert.equal(last.bridge.running, true);
  const exited = once(server.child, 'exit');
  server.child.stdin.end();
  const [code] = await exited;
  assert.equal(code, 0);
  assert.equal(server.stderr(), '');
  await waitFor(() => !pidAlive(bridgePid), 6000);
  assert.equal(existsSync(join(server.runtime, 'bridge.json')), false);
  assert.equal((await fetch(origin + '/api/health').catch(() => ({ status: 0 }))).status, 0);
});
