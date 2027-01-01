// Windows smoke check for the independent App Server path. The check is
// intentionally separate from the macOS desktop observer tests because the
// shared-desktop forwarder is not part of the Windows path.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveCodex } from '../plugins/codex-lan-companion/lib/config.mjs';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.log('Windows check skipped on ' + process.platform + '. Run `npm run check:windows` on Windows.');
  process.exit(0);
}

const major = Number(process.versions.node.split('.')[0]);
if (!Number.isInteger(major) || major < 18) throw new Error('Node.js 18 or newer is required');

const codex = resolveCodex(
  { codex: process.env.CODEX_LAN_CODEX || undefined },
  { env: process.env, platform: 'win32' },
);
if (!codex) {
  throw new Error('Codex CLI was not found. Set CODEX_LAN_CODEX to an absolute codex.exe or codex.cmd path.');
}

const root = mkdtempSync(join(tmpdir(), 'codex-lan-windows-check-'));
const runtime = join(root, 'bridge-runtime');
const config = join(root, 'companion.json');
writeFileSync(
  config,
  JSON.stringify({
    host: '127.0.0.1',
    port: 0,
    allowHttp: true,
    cwd: root,
    codex,
  }) + '\n',
);

const serverPath = fileURLToPath(new URL('../plugins/codex-lan-companion/server.mjs', import.meta.url));
const child = spawn(process.execPath, [serverPath], {
  env: {
    ...process.env,
    CODEX_LAN_CONFIG: config,
    CODEX_LAN_BRIDGE_RUNTIME: runtime,
    CODEX_LAN_DESKTOP_BRIDGE_DIR: join(root, 'no-desktop-bridge'),
    CODEX_LAN_BRIDGE_TRANSPORT: 'native',
    CODEX_LAN_BRIDGE_HEARTBEAT_TIMEOUT_MS: '3000',
  },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buffer = '';
let nextId = 0;
let stderr = '';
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
child.stderr.setEncoding('utf8');
child.stderr.on('data', (chunk) => (stderr += chunk));

function rpc(method, params = {}, timeoutMs = 30000) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out waiting for ${method}`));
    }, timeoutMs);
    pending.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function close() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.stdin.end();
  await Promise.race([exited, delay(8000).then(() => child.kill())]);
}

try {
  const initialized = await rpc('initialize', { protocolVersion: '2026-01-26', capabilities: {} });
  if (initialized.error) throw new Error(initialized.error.message);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const response = await rpc('tools/call', { name: 'lan_gateway_start', arguments: {} });
  if (response.error) throw new Error(response.error.message);
  const status = response.result?.structuredContent;
  if (!status?.running || !status.appServer || !/^http:\/\//.test(status.origin || '')) {
    throw new Error(`Independent App Server did not start correctly: ${JSON.stringify(status)}`);
  }
  console.log(`Windows independent App Server check passed at ${status.origin}`);
} catch (error) {
  const detail = stderr.trim() ? `\n${stderr.trim()}` : '';
  throw new Error(`${error.message}${detail}`);
} finally {
  await close();
  rmSync(root, { recursive: true, force: true });
}
