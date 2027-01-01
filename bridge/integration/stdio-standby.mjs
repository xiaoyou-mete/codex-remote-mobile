// Disposable macOS experiment only. Keep a second reference to the anonymous
// endpoints. A standby never reads or writes while the primary is alive.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, createWriteStream, statSync } from 'node:fs';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { StdioClient } from '../src/stdio-client.mjs';

const root = process.env.CODEX_HOME;
if (
  !/^\/private\/tmp\/codex-lan-probe-[a-zA-Z0-9]{6}$/.test(root) ||
  statSync(root).uid !== process.getuid() ||
  (statSync(root).mode & 0o777) !== 0o700
)
  throw Error('DISPOSABLE_PROFILE_REQUIRED');
const pid = process.ppid;
const primary = spawn(
  process.execPath,
  [fileURLToPath(new URL('stdio-host.mjs', import.meta.url)), String(pid)],
  {
    stdio: ['inherit', 'inherit', 'inherit', 3, 4, 'ipc'],
  },
);
let target;
primary.on('message', (packet) => {
  if (packet.phase !== 'fault' || target || !packet.threadId || !packet.turnId) return;
  target = packet;
  primary.kill('SIGKILL');
});
const [, signal] = await once(primary, 'exit');
if (!signal || process.ppid !== pid) process.exit(0);

const input = createWriteStream(null, { fd: 3 });
const output = createReadStream(null, { fd: 4 });
const client = new StdioClient({
  desktopInput: process.stdin,
  desktopOutput: process.stdout,
  serverInput: input,
  serverOutput: output,
});
client.forwarding.catch(() => process.exit(1));
output.once('close', () => process.exit(0));
// Never issue a second initialize or replay a request. No grant survives.
// Only the fault-injection harness may verify its own synthetic thread.
if (target) {
  const socket = connect(root + '/lab.sock');
  socket.on('error', () => {});
  const report = (data) => socket.write(JSON.stringify({ pid, ...data }) + '\n');
  const { threadId, turnId } = target;
  client.initialized = true;
  client.watch(threadId);
  let continued = 0;
  client.on('notification', (m) => {
    if (m.params.threadId !== threadId) return;
    if (m.method === 'item/agentMessage/delta' && m.params.turnId === turnId) continued++;
    if (m.method === 'turn/completed' && m.params.turn.id === turnId)
      verify(m.params.turn.status).catch(() => report({ failed: 'post-crash-read' }));
  });
  async function verify(terminal) {
    const { thread } = await client.request('thread/read', { threadId, includeTurns: false });
    const read = await client.request('mcpServer/tool/call', {
      threadId,
      server: 'codex_app',
      tool: 'read_thread',
      arguments: { threadId, includeTurns: false },
    });
    const value = JSON.stringify([read.structuredContent, read.content]);
    const matched = !read.isError && value.includes(threadId) && value.includes('idle');
    const passed =
      signal === 'SIGKILL' &&
      continued > 0 &&
      process.ppid === pid &&
      terminal === 'completed' &&
      thread.id === threadId &&
      thread.status.type === 'idle' &&
      matched;
    report({
      phase: 'primary-killed',
      continued,
      signal,
      terminal,
      matched,
      done: passed,
      failed: passed ? undefined : 'invalid-recovery',
    });
    client.unwatch(threadId);
  }
}
