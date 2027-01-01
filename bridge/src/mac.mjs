import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DesktopSession, threadPattern } from './desktop-session.mjs';

const { values: v } = parseArgs({
  options: {
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8787' },
    cert: { type: 'string' },
    key: { type: 'string' },
    thread: { type: 'string' },
    socket: { type: 'string' },
    queue: { type: 'boolean' },
  },
});
if (
  !/^\d+$/.test(v.port) ||
  Number(v.port) > 65535 ||
  !!v.key !== !!v.cert ||
  (v.thread && !threadPattern.test(v.thread)) ||
  (v.host !== '127.0.0.1' && !v.cert)
)
  throw Error('Check --port, --thread and LAN certificate options');
const gatewayOptions = {
  host: v.host,
  port: Number(v.port),
  tls: v.cert ? { cert: readFileSync(v.cert), key: readFileSync(v.key) } : undefined,
};
const watcher = spawn(
  fileURLToPath(new URL('../.build/codex-watch', import.meta.url)),
  [v.socket ? '--control' : v.queue ? '--queue' : '--menu'],
  { stdio: ['pipe', 'pipe', 'inherit'] },
);
function report(message) {
  if (watcher.stdin.writable) watcher.stdin.write(JSON.stringify(message) + '\n');
}
const session = new DesktopSession({ report, gatewayOptions, socket: v.socket, queue: v.queue });
function share(id) {
  session.share(id).catch(() => report({ state: 'error' }));
}
createInterface({ input: watcher.stdout }).on('line', (line) => {
  if (stopped) return;
  if (line === 'stop') return void session.revoke();
  if (line === 'pair') return session.pair();
  if (line.startsWith('share ')) return share(line.slice(6));
  if (!/^\[(?:\d+(?:, \d+)*)?\]$/.test(line)) return;
  const last = session.pid;
  session.observe(JSON.parse(line));
  if (session.pid && last !== session.pid) {
    if (v.thread) share(v.thread);
    else void session.prepare();
  }
});
let stopped = false;
async function shutdown() {
  if (stopped) return;
  stopped = true;
  watcher.kill();
  await session.revoke();
}
watcher.stdin.on('error', shutdown);
watcher.on('error', () => {
  console.error('请先执行 npm run build:mac');
  process.exitCode = 1;
  void shutdown();
});
watcher.once('exit', shutdown);
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
