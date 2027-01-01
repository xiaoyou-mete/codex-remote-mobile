// Standalone LAN Bridge process for Codex LAN Companion.
// It owns the mobile gateway and its private App Server connection. The MCP
// server talks to it through a local socket or Windows named pipe.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, unlinkSync, closeSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname } from 'node:path';
import { EventEmitter } from 'node:events';
import { CodexBridge } from './lib/bridge.mjs';
import { StdioAppServer } from './lib/app-server-stdio.mjs';
import { connectDesktopApp, desktopBridgeDir } from './lib/shared-app-server.mjs';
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
const devicesPath = `${runtime}/devices.json`;
const uploadsDir = `${runtime}/uploads`;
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
const desktopDir = desktopBridgeDir(process.env);
let app = null;
let bridge = null;
let gateway = null;
let starting = null;
let problem = null;
let sharedMode = false;
let sharedInfo = null;
let syncing = null;
let syncTimer = null;
const ephemeralThreads = new Set();
const sharedThreads = new Map();
const recentlyCreated = new Map();
const RECENT_CREATE_GRACE_MS = 15000;
const sharedRecord = (thread) => ({
  id: thread.id,
  name: thread.name || thread.title || thread.preview || thread.id,
  preview: thread.preview || '',
  status: thread.status || { type: 'notLoaded' },
  ...(thread.cwd ? { cwd: thread.cwd } : {}),
  ...(thread.updatedAt !== undefined ? { updatedAt: thread.updatedAt } : {}),
  ...(thread.recencyAt !== undefined ? { recencyAt: thread.recencyAt } : {}),
});
const need = (condition, code, message) => { if (!condition) throw Object.assign(new Error(message ?? code), { code }); };
const needGateway = () => need(gateway, 'GATEWAY_OFF', 'Phone access is off.');
const id32 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isId = (v) => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);

function stopSyncTimer() {
  clearInterval(syncTimer);
  syncTimer = null;
}
function startSyncTimer() {
  if (syncTimer) return;
  syncTimer = setInterval(() => {
    void syncSharedThreads().catch(() => {});
  }, 1500);
  syncTimer.unref?.();
}

// Mirror the desktop's session history (thread/list) into the phone's session
// list. Only threads the desktop already has loaded are attached eagerly so
// live events and approvals reach the phone; historical threads are resumed
// lazily when the phone selects them.
async function syncSharedThreads() {
  if (!sharedMode || !app?.initialized || !bridge) return;
  if (syncing) return syncing;
  const client = app;
  syncing = (async () => {
    const listed = new Map();
    let cursor;
    let pages = 0;
    do {
      const page = await client.request(
        'thread/list',
        {
          limit: 100,
          sortKey: 'recency_at',
          sortDirection: 'desc',
          // Empty array includes all model providers (omitting defaults to active provider only).
          modelProviders: [],
          sourceKinds: ['cli', 'vscode', 'exec', 'appServer', 'unknown'],
          ...(cursor ? { cursor } : {}),
        },
        { timeoutMs: 8000 },
      );
      for (const thread of page?.data ?? []) {
        if (!isId(thread?.id) || thread.ephemeral) continue;
        const prev = listed.get(thread.id);
        if (
          !prev ||
          (thread.recencyAt ?? thread.updatedAt ?? 0) > (prev.recencyAt ?? prev.updatedAt ?? 0) ||
          ((thread.recencyAt ?? thread.updatedAt ?? 0) === (prev.recencyAt ?? prev.updatedAt ?? 0) && !prev.name && thread.name)
        ) {
          listed.set(thread.id, {
            ...prev,
            ...thread,
            name: thread.name || prev?.name || null,
            preview: thread.preview || prev?.preview || '',
          });
        }
      }
      cursor = page?.nextCursor;
      pages++;
    } while (cursor && pages < 20);

    const loaded = new Set();
    cursor = undefined;
    do {
      const page = await client.request('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      for (const id of page?.data ?? []) if (isId(id)) loaded.add(id);
      cursor = page?.nextCursor;
    } while (cursor);
    if (app !== client || !client.initialized || !sharedMode || !bridge) return;

    // Loaded persistent threads missing from history (e.g. a brand new thread)
    // are still shown; ephemeral drafts (fresh New Chat) are always hidden.
    for (const id of loaded) {
      if (listed.has(id) || ephemeralThreads.has(id)) continue;
      try {
        const { thread } = await client.request('thread/read', { threadId: id, includeTurns: false });
        if (thread?.ephemeral) {
          ephemeralThreads.add(id);
          continue;
        }
        if (thread?.id === id) listed.set(id, thread);
      } catch {}
    }
    if (app !== client || !client.initialized || !sharedMode || !bridge) return;
    for (const id of [...ephemeralThreads]) if (!loaded.has(id)) ephemeralThreads.delete(id);
    const now = Date.now();
    for (const [id, entry] of [...recentlyCreated]) {
      if (listed.has(id) || now - entry.at > RECENT_CREATE_GRACE_MS) {
        recentlyCreated.delete(id);
        continue;
      }
      listed.set(id, entry.thread);
    }

    for (const id of loaded) {
      if (!listed.has(id) || bridge.threads.has(id)) continue;
      await bridge.attachThread(id).catch(() => {});
    }
    if (app !== client || !client.initialized || !sharedMode || !bridge) return;

    const visible = new Set(listed.keys());
    for (const id of visible) bridge.scope.add(id);
    for (const id of [...bridge.scope]) if (!visible.has(id)) bridge.scope.delete(id);
    for (const id of [...bridge.threads]) {
      if (visible.has(id)) continue;
      bridge.threads.delete(id);
      bridge.client.unwatch?.(id);
    }
    sharedThreads.clear();
    for (const [id, thread] of listed) {
      const item = sharedRecord(thread);
      sharedThreads.set(id, { ...item, title: threads.get(id)?.title || item.name });
    }
  })()
    .catch(() => {})
    .finally(() => {
      syncing = null;
    });
  return syncing;
}

function setApp(client, next, { shared = false, info = null } = {}) {
  app = client;
  bridge = next;
  sharedMode = shared;
  sharedInfo = info;
  next.on('thread.name', ({ threadId, name }) => {
    if (bridge !== next || !threadId || !name) return;
    const recent = recentlyCreated.get(threadId);
    if (recent?.thread) recent.thread = { ...recent.thread, name };
    const sharedEntry = sharedThreads.get(threadId);
    if (sharedEntry) sharedThreads.set(threadId, { ...sharedEntry, name, title: name });
    const localEntry = threads.get(threadId);
    if (localEntry) threads.set(threadId, { ...localEntry, title: name });
  });
  client.once('disconnected', () => {
    if (app !== client) return;
    const oldBridge = bridge;
    threads.clear();
    sharedThreads.clear();
    recentlyCreated.clear();
    sharedInfo = null;
    stopSyncTimer();
    if (gateway) problem = 'APP_SERVER_DISCONNECTED';
    const stopping = stopGateway().catch(() => {});
    app = null;
    stopping.finally(() => {
      if (bridge === oldBridge) bridge = null;
    });
  });
}

async function startGateway() {
  if (gateway?.origin) return status();
  if (starting) return starting;
  starting = (async () => {
    const config = loadConfig();
    if (!app?.initialized) {
      let client = null;
      let info = null;
      try {
        const opened = await connectDesktopApp({ dir: desktopDir, waitMs: 8000 });
        client = opened.app;
        info = opened.info;
      } catch (error) {
        if (error.code !== 'DESKTOP_BRIDGE_NOT_READY') throw error;
      }
      const shared = !!client;
      if (!client) {
        const codex = resolveCodex(config);
        need(codex, 'CODEX_NOT_FOUND', 'Codex CLI was not found. Set "codex" in ' + config.path);
        client = new StdioAppServer({ command: codex });
        await client.connect();
      }
      const next = new CodexBridge(client, {
        threadIds: [],
        uploadDir: uploadsDir,
        defaultCwd: config.cwd ?? null,
        feedbackFile: `${runtime}/feedback.json`,
      });
      setApp(client, next, { shared, info });
      if (shared) await syncSharedThreads();
    }
    const current = new MobileGateway(bridge, {
      host: config.host,
      port: config.port,
      tls: config.cert ? readTls(config) : undefined,
      allowHttp: config.allowHttp,
      sync: sharedMode ? syncSharedThreads : undefined,
      list: sharedMode ? threadList : undefined,
      create: createPhoneThread,
      sessionFile: devicesPath,
    });
    await current.listen();
    gateway = current;
    problem = null;
    if (sharedMode) startSyncTimer();
    return status();
  })();
  try { return await starting; }
  catch (error) { problem = error.code ?? 'BRIDGE_ERROR'; throw error; }
  finally { starting = null; }
}
async function stopGateway() {
  stopSyncTimer();
  const current = gateway;
  gateway = null;
  if (current) await current.close();
  return status();
}
async function threadList() {
  if (!app?.initialized || !bridge)
    return [...threads.values()].map((thread) => ({ ...thread, status: { type: 'notLoaded' } }));
  if (sharedMode) {
    await syncSharedThreads();
    return [...sharedThreads.values()].map((thread) => ({
      ...thread,
      title: thread.title || thread.name || thread.preview || thread.id,
    }));
  }
  const live = await bridge.listThreads().catch(() => []);
  return [...threads.values()].map((thread) => ({
    ...thread,
    ...(live.find((item) => item.id === thread.id) ?? { status: { type: 'notLoaded' } }),
  }));
}
async function status() {
  let config = null;
  try { config = loadConfig(); }
  catch (error) { return { running: !!gateway, problem: error.code ?? 'CONFIG_INVALID', origin: gateway?.origin ?? null, leases: activeLeases().length }; }
  // The desktop panel lists only tasks created for the phone. Shared desktop
  // history is exposed to paired phones through the gateway, not here.
  const visible = app?.initialized ? new Map((await threadList()).map((t) => [t.id, t])) : new Map();
  const panelThreads = [...threads.values()].map((thread) => ({
    ...thread,
    ...(visible.get(thread.id) ?? { status: { type: 'notLoaded' } }),
  }));
  return {
    running: !!gateway,
    starting: !!starting,
    origin: gateway?.origin ?? null,
    mode: config.host === '127.0.0.1' ? 'loopback' : 'lan',
    host: config.host,
    port: config.port,
    tls: !!config.cert,
    cwd: config.cwd ?? null,
    codexFound: !!resolveCodex(config),
    appServer: !!app?.initialized,
    appMode: app?.initialized ? (sharedMode ? 'desktop' : 'isolated') : null,
    sharedPid: sharedInfo?.pid ?? null,
    sharedTools: sharedInfo?.tools ?? null,
    problem,
    devices: gateway ? gateway.deviceList() : [],
    threads: panelThreads,
    leases: activeLeases().length,
  };
}
async function createPhoneThread(params = {}) {
  need(app?.initialized && bridge, 'DISCONNECTED', 'App Server is not connected.');
  const noWorkspace = params.cwd === null || params.cwd === '';
  let targetCwd = params.cwd;
  if (noWorkspace) {
    targetCwd = null;
  } else if (targetCwd === undefined) {
    let fallbackCwd = bridge.defaultCwd || null;
    if (!fallbackCwd) {
      try {
        fallbackCwd = loadConfig().cwd ?? null;
      } catch {}
    }
    targetCwd = fallbackCwd || undefined;
  }
  const result = await bridge.createThread({
    ...params,
    cwd: targetCwd,
  });
  const created = result.thread;
  if (sharedMode) {
    recentlyCreated.set(created.id, { thread: created, at: Date.now() });
    sharedThreads.set(created.id, {
      ...sharedRecord(created),
      title: created.name || created.preview || '新会话',
    });
  } else {
    threads.set(created.id, { id: created.id, title: created.name || '' });
  }
  return result;
}
async function createThread({ title } = {}) {
  need(app?.initialized, 'GATEWAY_OFF', 'Turn on phone access first.');
  const config = loadConfig();
  need(config.cwd, 'CWD_NOT_CONFIGURED', 'Set "cwd" in ' + config.path + ' before creating tasks.');
  need(typeof title === 'string' && title.trim().length >= 1 && title.length <= 60, 'INVALID_TITLE');
  const name = title.trim();
  const { thread } = await app.request('thread/start', { cwd: config.cwd });
  need(isId(thread?.id) && !threads.has(thread.id), 'THREAD_START_FAILED');
  bridge.scope.add(thread.id);
  if (!bridge.threads.has(thread.id)) await bridge.attachThread(thread.id);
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
  'pairing.create': ({ digest, codeDigest, threadId } = {}) => {
    needGateway();
    need(bridge, 'BRIDGE_UNAVAILABLE', 'Bridge is not ready.');
    need(!threadId || (isId(threadId) && bridge.scope.has(threadId)), 'THREAD_NOT_FOUND');
    return gateway.registerTicket(digest, { codeDigest, threadIds: threadId ? [threadId] : null });
  },
  'pairing.cancel': ({ digest } = {}) => { needGateway(); need(id32(digest), 'INVALID_DIGEST'); gateway.cancelTicket(digest); return {}; },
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
  stopSyncTimer();
  const current = gateway;
  gateway = null;
  if (current) await current.close().catch(() => {});
  const currentApp = app;
  app = null;
  bridge = null;
  sharedMode = false;
  sharedInfo = null;
  await currentApp?.close().catch(() => {});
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
// Automatically enable phone access as soon as the Bridge process starts.
void startGateway().catch(() => {});
const leaseStartedAt = Date.now();
const leaseTimer = setInterval(() => {
  const now = Date.now();
  for (const [id, lease] of leases) if (now - lease.lastSeen > heartbeatTimeoutMs) leases.delete(id);
  if (!leases.size && activeLeases().length === 0 && now - leaseStartedAt > heartbeatTimeoutMs) void shutdown();
}, Math.max(100, Math.min(1000, Math.floor(heartbeatTimeoutMs / 3))));
leaseTimer.unref();
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
