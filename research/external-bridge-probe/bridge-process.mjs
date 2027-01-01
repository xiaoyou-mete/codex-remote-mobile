// Standalone LAN Bridge process for the isolated external-process probe.
// It owns the mobile gateway and its private App Server connection. The MCP
// server talks to it through a local socket or Windows named pipe.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, unlinkSync, closeSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { EventEmitter } from 'node:events';
import { CodexBridge } from './lib/bridge.mjs';
import { StdioAppServer } from './lib/app-server-stdio.mjs';
import { MobileGateway } from './lib/gateway.mjs';
import { loadConfig, readTls, resolveCodex } from './lib/config.mjs';

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  const value = process.argv[i];
  if (value.startsWith('--')) args.set(value.slice(2), process.argv[++i]);
}
const transport = args.get('transport') || process.env.CODEX_EXTERNAL_BRIDGE_TRANSPORT || 'native';
const runtime = args.get('runtime') || process.env.CODEX_EXTERNAL_BRIDGE_RUNTIME;
const endpoint = args.get('endpoint') || process.env.CODEX_EXTERNAL_BRIDGE_ENDPOINT;
const token = args.get('token') || process.env.CODEX_EXTERNAL_BRIDGE_TOKEN;
const heartbeatTimeoutMs = Number(args.get('heartbeat-timeout-ms') || process.env.CODEX_EXTERNAL_BRIDGE_HEARTBEAT_TIMEOUT_MS || 30000);
if (!runtime || !endpoint || !token) throw new Error('runtime, endpoint and token are required');
mkdirSync(runtime, { recursive: true, mode: 0o700 });
const lockPath = `${runtime}/bridge.lock`;
const statePath = `${runtime}/bridge.json`;
let lockFd;
let server;
let shuttingDown = false;
const instanceId = randomUUID();
const leases = new Map();
const sockets = new Set();
const events = new EventEmitter();

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function acquireLock() {
  try {
    lockFd = openSync(lockPath, 'wx', 0o600);
    writeFileSync(lockFd, String(process.pid));
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let pid = 0;
    try { pid = Number(readFileSync(lockPath, 'utf8')); } catch {}
    if (pidAlive(pid)) process.exit(17);
    try { unlinkSync(lockPath); } catch {}
    lockFd = openSync(lockPath, 'wx', 0o600);
    writeFileSync(lockFd, String(process.pid));
    return true;
  }
}
function writeState(extra = {}) {
  writeFileSync(statePath, JSON.stringify({
    pid: process.pid,
    endpoint,
    instanceId,
    protocolVersion: 1,
    startedAt: Date.now(),
    heartbeatTimeoutMs,
    ...extra,
  }) + '\n', { mode: 0o600 });
}
function removeFile(path) {
  try { unlinkSync(path); } catch {}
}
function parseEndpoint(value) {
  if (!value.startsWith('tcp://')) return { path: value };
  const [host, port] = value.slice(6).split(':');
  return { host, port: Number(port) };
}
function send(socket, value) {
  if (!socket.destroyed) socket.write(JSON.stringify(value) + '\n');
}
function ipcSend(value) {
  if (process.connected) process.send?.({ type: 'response', ...value });
}
function onIpcMessage(packet) {
  if (packet?.type !== 'request') return;
  const socket = { destroyed: false, write: (line) => {
    try { ipcSend(JSON.parse(line)); } catch { ipcSend({ id: packet.id, error: { code: 'BRIDGE_PROTOCOL', message: 'Invalid response' } }); }
  }};
  void handle(socket, packet);
}
function authorized(packet) {
  return packet?.token === token;
}
function activeLeases() {
  return [...leases.values()].filter((lease) => Date.now() - lease.lastSeen <= heartbeatTimeoutMs);
}

const threads = new Map();
let app = null;
let bridge = null;
let gateway = null;
let starting = null;
let problem = null;
const need = (condition, code, message) => { if (!condition) throw Object.assign(new Error(message ?? code), { code }); };
const needGateway = () => need(gateway, 'GATEWAY_OFF', 'Phone access is off.');
const id32 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isId = (v) => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);

async function startGateway() {
  if (gateway?.origin) return status();
  if (starting) return starting;
  starting = (async () => {
    const config = loadConfig();
    const codex = resolveCodex(config);
    need(codex, 'CODEX_NOT_FOUND', 'Codex CLI was not found. Set "codex" in ' + config.path);
    if (!app?.initialized) {
      const client = new StdioAppServer({ command: codex });
      const next = new CodexBridge(client, { threadIds: [] });
      await client.connect();
      client.once('disconnected', () => {
        threads.clear();
        problem = 'APP_SERVER_DISCONNECTED';
        void stopGateway();
      });
      app = client;
      bridge = next;
    }
    const current = new MobileGateway(bridge, {
      host: config.host,
      port: config.port,
      tls: config.cert ? readTls(config) : undefined,
    });
    await current.listen();
    gateway = current;
    problem = null;
    return status();
  })();
  try { return await starting; }
  catch (error) { problem = error.code ?? 'BRIDGE_ERROR'; throw error; }
  finally { starting = null; }
}
async function stopGateway() {
  const current = gateway;
  gateway = null;
  if (current) await current.close();
  return status();
}
async function threadList() {
  const live = app?.initialized ? await bridge.listThreads().catch(() => []) : [];
  return [...threads.values()].map((thread) => ({
    ...thread,
    ...(live.find((item) => item.id === thread.id) ?? { status: { type: 'notLoaded' } }),
  }));
}
async function status() {
  let config = null;
  try { config = loadConfig(); }
  catch (error) { return { running: !!gateway, problem: error.code ?? 'CONFIG_INVALID', origin: gateway?.origin ?? null, leases: activeLeases().length }; }
  return {
    running: !!gateway,
    origin: gateway?.origin ?? null,
    mode: config.host === '127.0.0.1' ? 'loopback' : 'lan',
    host: config.host,
    port: config.port,
    tls: !!config.cert,
    cwd: config.cwd ?? null,
    codexFound: !!resolveCodex(config),
    appServer: !!app?.initialized,
    problem,
    devices: gateway ? gateway.deviceList() : [],
    pending: gateway ? gateway.pendingList() : [],
    threads: await threadList(),
    leases: activeLeases().length,
  };
}
async function createThread({ title } = {}) {
  need(app?.initialized, 'GATEWAY_OFF', 'Turn on phone access first.');
  const config = loadConfig();
  need(config.cwd, 'CWD_NOT_CONFIGURED', 'Set "cwd" in ' + config.path + ' before creating tasks.');
  need(typeof title === 'string' && title.trim().length >= 1 && title.length <= 60, 'INVALID_TITLE');
  const name = title.trim();
  const { thread } = await app.request('thread/start', { cwd: config.cwd });
  need(isId(thread?.id) && !bridge.threads.has(thread.id), 'THREAD_START_FAILED');
  bridge.scope.add(thread.id);
  await bridge.attachThread(thread.id);
  await app.request('thread/name/set', { threadId: thread.id, name }).catch(() => {});
  const record = { id: thread.id, title: name };
  threads.set(thread.id, record);
  return record;
}
const methods = {
  hello: async () => ({ pid: process.pid, instanceId, protocolVersion: 1, leases: activeLeases().length }),
  'lease.acquire': ({ leaseId } = {}) => {
    need(isId(leaseId), 'INVALID_LEASE');
    leases.set(leaseId, { lastSeen: Date.now() });
    return { leaseId, heartbeatTimeoutMs };
  },
  'lease.heartbeat': ({ leaseId } = {}) => {
    need(isId(leaseId) && leases.has(leaseId), 'LEASE_NOT_FOUND');
    leases.get(leaseId).lastSeen = Date.now();
    return { ok: true, at: Date.now() };
  },
  'lease.release': ({ leaseId } = {}) => { leases.delete(leaseId); return { ok: true }; },
  // Reply first so the controller can wait for this exact instance to exit
  // instead of waiting on its RPC timeout.
  shutdown: async () => { setTimeout(() => void shutdown(), 25); return { stopped: true }; },
  status,
  'gateway.start': startGateway,
  'gateway.stop': stopGateway,
  'pairing.create': ({ digest, access, threadId } = {}) => {
    needGateway();
    need(!threadId || (isId(threadId) && threads.has(threadId)), 'THREAD_NOT_FOUND');
    need(!threadId || bridge.threads.has(threadId), 'THREAD_NOT_LOADED');
    return gateway.registerTicket(digest, { access, threadIds: threadId ? [threadId] : null });
  },
  'pairing.cancel': ({ digest } = {}) => { needGateway(); need(id32(digest), 'INVALID_DIGEST'); gateway.cancelTicket(digest); return {}; },
  'pairing.confirm': ({ id, code } = {}) => { needGateway(); return gateway.confirmPending(id, code); },
  'pairing.reject': ({ id } = {}) => { needGateway(); gateway.rejectPending(id); return {}; },
  'devices.list': () => { needGateway(); return gateway.deviceList(); },
  'devices.revoke': ({ id } = {}) => { needGateway(); gateway.revokeDevice(id); return {}; },
  'threads.list': threadList,
  'threads.create': createThread,
};

async function handle(socket, packet) {
  if (!authorized(packet)) return send(socket, { id: packet?.id, error: { code: 'UNAUTHORIZED', message: 'Invalid local token' } });
  const method = methods[packet.method];
  if (!method) return send(socket, { id: packet.id, error: { code: 'UNKNOWN_METHOD', message: packet.method } });
  try { send(socket, { id: packet.id, result: await method(packet.params ?? {}) }); }
  catch (error) { send(socket, { id: packet.id, error: { code: error.code ?? 'BRIDGE_ERROR', message: error.message } }); }
}
function onConnection(socket) {
  sockets.add(socket);
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let packet;
      try { packet = JSON.parse(line); }
      catch { send(socket, { id: null, error: { code: 'PARSE_ERROR', message: 'Invalid JSON' } }); continue; }
      void handle(socket, packet);
    }
  });
  socket.on('close', () => sockets.delete(socket));
  socket.on('error', () => sockets.delete(socket));
}
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(leaseTimer);
  const current = gateway;
  gateway = null;
  if (current) await current.close().catch(() => {});
  await app?.close().catch(() => {});
  for (const socket of sockets) socket.destroy();
  if (server) await new Promise((resolve) => server.close(() => resolve()));
  removeFile(statePath);
  if (process.platform !== 'win32' && !endpoint.startsWith('tcp://')) removeFile(endpoint);
  try { if (lockFd !== undefined) closeSync(lockFd); } catch {}
  removeFile(lockPath);
  process.exit(0);
}

acquireLock();
// The lock proves no healthy Bridge owns the endpoint. A SIGKILL can leave
// the Unix socket pathname behind, so remove that stale pathname before bind.
if (transport === 'native' && !endpoint.startsWith('tcp://')) removeFile(endpoint);
writeState();
if (transport === 'ipc') {
  writeState({ readyAt: Date.now(), controlEndpoint: endpoint });
  process.on('message', onIpcMessage);
} else {
  server = createServer(onConnection);
  const listening = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(parseEndpoint(endpoint), () => resolve());
  });
  await listening;
  const bound = server.address();
  const controlEndpoint = typeof bound === 'object' && bound
    ? `tcp://${bound.address}:${bound.port}`
    : endpoint;
  writeState({ readyAt: Date.now(), controlEndpoint });
}
const leaseStartedAt = Date.now();
const leaseTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, lease] of leases) if (now - lease.lastSeen > heartbeatTimeoutMs) leases.delete(id);
  if (!leases.size && activeLeases().length === 0 && now - leaseStartedAt > heartbeatTimeoutMs) void shutdown();
}, Math.max(100, Math.min(1000, Math.floor(heartbeatTimeoutMs / 3))));
leaseTimer.unref();
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
