// Stdio forwarder inserted between the Codex desktop and its CLI's app-server.
// It preserves the desktop's own protocol stream, exposes a local control
// socket so the LAN Bridge can join the same App Server session, and marks
// itself as the main host once the desktop tools (`codex_app.read_thread`)
// are available. Forwarding must keep working even when no Bridge is attached.
import { createReadStream, createWriteStream, mkdirSync, unlinkSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { StdioClient } from './stdio-client.mjs';

const dir = process.env.CODEX_LAN_DESKTOP_BRIDGE_DIR;
if (!dir || !process.env.HOME) process.exit(2);
process.umask(0o077);
const logs = join(dir, 'logs');
try {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(logs, { recursive: true, mode: 0o700 });
} catch {}
const logPath = join(logs, `observer-${process.pid}.log`);
function log(line) {
  try {
    appendFileSync(logPath, `${new Date().toISOString()} pid=${process.pid} ${line}\n`);
  } catch {}
}

const startedAt = Date.now();
let client;
try {
  client = new StdioClient({
    desktopInput: process.stdin,
    desktopOutput: process.stdout,
    serverInput: createWriteStream(null, { fd: 3 }),
    serverOutput: createReadStream(null, { fd: 4 }),
  });
} catch (error) {
  log('client init failed: ' + error.message);
  process.exit(3);
}

const sockPath = join(dir, `observer-${process.pid}.sock`);
const sockets = new Set();
let server = null;
let closing = false;
let host = false;
let tools = 0;

function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  try {
    unlinkSync(sockPath);
  } catch {}
  for (const socket of sockets) socket.destroy();
  try {
    server?.close();
  } catch {}
  process.exit(code);
}

const hello = () => ({
  op: 'hello',
  pid: process.pid,
  startedAt,
  ready: client.initialized,
  host,
  tools,
  version: 1,
});

function broadcast(packet) {
  const line = JSON.stringify(packet) + '\n';
  for (const socket of sockets) {
    if (socket.destroyed) continue;
    try {
      socket.write(line);
    } catch {}
  }
}

function handlePacket(socket, packet, send) {
  const id = packet.id;
  const reply = (value) => {
    if (id !== undefined) send({ id, ...value });
  };
  try {
    if (packet.op === 'hello') return reply(hello());
    if (packet.op === 'watch') {
      if (typeof packet.threadId !== 'string' || !packet.threadId) throw Error('INVALID_THREAD');
      client.watch(packet.threadId);
      return reply({ ok: true });
    }
    if (packet.op === 'unwatch') {
      if (typeof packet.threadId !== 'string' || !packet.threadId) throw Error('INVALID_THREAD');
      client.unwatch(packet.threadId);
      return reply({ ok: true });
    }
    if (packet.op === 'respond') {
      client.respond(packet.requestId, packet.result);
      return reply({ ok: true });
    }
    if (packet.op === 'request') {
      if (typeof packet.method !== 'string' || !packet.method) throw Error('INVALID_METHOD');
      const timeout = Number.isFinite(packet.timeoutMs)
        ? Math.min(Math.max(Math.round(packet.timeoutMs), 100), 60000)
        : 15000;
      client
        .request(packet.method, packet.params ?? {}, timeout)
        .then((result) => reply({ result }))
        .catch((error) =>
          reply({
            error: {
              code: error?.code ?? 'RPC_FAILED',
              message: error?.message || 'App Server request failed',
            },
          }),
        );
      return;
    }
    reply({ error: { code: 'UNKNOWN_OP', message: 'Unknown observer operation' } });
  } catch (error) {
    reply({
      error: {
        code: typeof error?.code === 'string' || typeof error?.code === 'number' ? error.code : 'OBSERVER_ERROR',
        message: error?.message || 'Observer request failed',
      },
    });
  }
}

function serve(socket) {
  sockets.add(socket);
  socket.setEncoding('utf8');
  let buffer = '';
  const send = (packet) => {
    if (socket.destroyed) return;
    try {
      socket.write(JSON.stringify(packet) + '\n');
    } catch {}
  };
  socket.on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let packet;
      try {
        packet = JSON.parse(line);
      } catch {
        continue;
      }
      if (!packet || typeof packet !== 'object') continue;
      handlePacket(socket, packet, send);
    }
  });
  socket.on('close', () => sockets.delete(socket));
  socket.on('error', () => {});
}

async function waitForReady(deadline) {
  while (!client.initialized && Date.now() < deadline && !closing) await delay(100);
  return client.initialized;
}

// The desktop may start several app-server processes. Only the one serving
// the desktop window advertises the codex_app host tools (read_thread).
async function detectHost() {
  const start = Date.now();
  if (!(await waitForReady(start + 45000))) {
    log('app-server did not become ready');
    return;
  }
  log('app-server ready');
  let first = true;
  while (!closing && client.initialized && !host && Date.now() - start < 60000) {
    await delay(first ? 1500 : 2000);
    const initial = first;
    first = false;
    if (!client.initialized) break;
    try {
      const mcp = await client.request(
        'mcpServerStatus/list',
        { serverName: 'codex_app', detail: 'toolsAndAuthOnly', limit: 10 },
        4000,
      );
      const entry = Array.isArray(mcp?.data) ? mcp.data.find((s) => s.name === 'codex_app') : null;
      if (entry?.tools?.read_thread && !entry.toolsError) {
        host = true;
        tools = Object.keys(entry.tools).length;
        log('host ready tools=' + tools);
        broadcast({ event: 'state', ...hello() });
        return;
      }
    } catch (error) {
      if (initial) log('host probe: ' + (error?.message || error));
    }
  }
  if (!host) log('host not detected');
}

client.on('ready', () => {
  broadcast({ event: 'ready', ...hello() });
  void detectHost();
});
client.on('disconnected', () => {
  log('app-server disconnected');
  broadcast({ event: 'disconnected' });
  setTimeout(() => shutdown(0), 30);
});
client.on('notification', (message) => broadcast({ event: 'notification', message }));
client.on('serverRequest', (message) => broadcast({ event: 'serverRequest', message }));
client.on('hostAnswer', (data) => broadcast({ event: 'hostAnswer', data }));
client.forwarding.then(
  () => shutdown(0),
  () => shutdown(1),
);

process.stdin.on('error', () => shutdown(1));
process.stdout.on('error', () => shutdown(1));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));
process.on('uncaughtException', (error) => {
  log('uncaught: ' + (error?.message || error));
  shutdown(1);
});
process.on('unhandledRejection', (error) => {
  log('unhandled: ' + (error?.message || error));
});
process.on('exit', () => {
  try {
    unlinkSync(sockPath);
  } catch {}
});

try {
  unlinkSync(sockPath);
} catch {}
server = createServer(serve);
server.on('error', (error) => {
  // A control socket failure must never stop forwarding the desktop's stream.
  log('control socket error: ' + (error?.code || error?.message || error));
});
try {
  server.listen(sockPath, () => log('control socket ready'));
} catch (error) {
  log('control listen failed: ' + (error?.message || error));
}
log('started');
