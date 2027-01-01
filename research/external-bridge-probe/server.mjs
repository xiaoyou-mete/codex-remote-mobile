// MCP stdio server for the external Bridge probe. It exposes the MCP App UI
// and controls one detached Bridge through a local IPC endpoint.
import { fork, spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { readFileSync as readText } from 'node:fs';
import { loadConfig } from './lib/config.mjs';

const version = '0.2.0-probe';
const serverInfo = { name: 'codex-lan-companion-external-probe', version };
const capabilities = { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } };
const UI = 'ui://codex-lan-companion-external-probe/';
const MIME = 'text/html;profile=mcp-app';
const isId = (v) => typeof v === 'string' && /^[\w-]{1,128}$/.test(v);
const isDigest = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isAccess = (v) => v === 'read' || v === 'control';
const fault = (code, message) => Object.assign(new Error(message ?? code), { code });
const runtime = process.env.CODEX_EXTERNAL_BRIDGE_RUNTIME || join(homedir(), '.codex-lan', 'external-bridge');
const transport = process.env.CODEX_EXTERNAL_BRIDGE_TRANSPORT || (process.env.CODEX_EXTERNAL_BRIDGE_CONTROL_PORT !== undefined ? 'tcp' : 'native');
const pipeId = Buffer.from(runtime).toString('hex').slice(0, 48);
const tcpPort = process.env.CODEX_EXTERNAL_BRIDGE_CONTROL_PORT;
const endpoint = transport === 'ipc'
  ? `ipc://${pipeId}`
  : tcpPort !== undefined
  ? `tcp://127.0.0.1:${tcpPort}`
  : process.platform === 'win32'
    ? `\\.\pipe\codex-lan-bridge-${pipeId}`
    : join(runtime, 'bridge.sock');
const heartbeatTimeoutMs = Number(process.env.CODEX_EXTERNAL_BRIDGE_HEARTBEAT_TIMEOUT_MS || 30000);

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function ensureControlFile() {
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const path = join(runtime, 'control.json');
  try {
    const fd = openSync(path, 'wx', 0o600);
    writeFileSync(fd, JSON.stringify({ endpoint, token: randomBytes(32).toString('hex'), transport }) + '\n');
    closeSync(fd);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  let control;
  try { control = JSON.parse(readFileSync(path, 'utf8')); } catch { rmSync(path, { force: true }); return ensureControlFile(); }
  if (typeof control.token !== 'string' || typeof control.endpoint !== 'string') {
    rmSync(path, { force: true });
    return ensureControlFile();
  }
  return { path, ...control };
}

class ExternalBridgeSupervisor {
  constructor() {
    this.control = ensureControlFile();
    this.child = null;
    this.leaseId = randomUUID();
    this.ready = false;
    this.disabled = false;
    this.stopping = false;
    this.starting = null;
    this.heartbeatTimer = null;
    this.recoverTimer = null;
    this.lastHeartbeat = null;
    this.pendingIpc = new Map();
  }
  currentEndpoint() {
    if (this.control.transport === 'ipc') return this.control.endpoint;
    if (!this.control.endpoint.startsWith('tcp://')) return this.control.endpoint;
    try {
      const state = JSON.parse(readFileSync(join(runtime, 'bridge.json'), 'utf8'));
      return state.controlEndpoint || this.control.endpoint;
    } catch {
      return this.control.endpoint;
    }
  }
  async rpc(method, params = {}, timeoutMs = 5000) {
    if (this.control.transport === 'ipc') {
      const child = this.child;
      if (!child?.connected) throw fault('BRIDGE_UNAVAILABLE', 'Bridge IPC is not connected');
      const id = randomUUID();
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.pendingIpc.delete(id); reject(fault('BRIDGE_UNAVAILABLE', 'Bridge IPC timed out')); }, timeoutMs);
        this.pendingIpc.set(id, { resolve, reject, timer });
        child.send({ type: 'request', id, token: this.control.token, method, params }, (error) => {
          if (!error) return;
          clearTimeout(timer);
          this.pendingIpc.delete(id);
          reject(fault('BRIDGE_UNAVAILABLE', error.message));
        });
      });
    }
    const target = this.currentEndpoint();
    const socket = target.startsWith('tcp://')
      ? createConnection({ host: target.slice(6).split(':')[0], port: Number(target.slice(6).split(':')[1]) })
      : createConnection(target);
    let buffer = '';
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.destroy(); reject(fault('BRIDGE_UNAVAILABLE', 'Bridge IPC timed out')); }, timeoutMs);
      const finish = (error, value) => { clearTimeout(timer); socket.destroy(); error ? reject(error) : resolve(value); };
      socket.setEncoding('utf8');
      socket.on('error', (error) => {
        const failure = fault('BRIDGE_UNAVAILABLE', error.message);
        failure.sysCode = error.code;
        finish(failure);
      });
      socket.on('data', (chunk) => {
        buffer += chunk;
        const end = buffer.indexOf('\n');
        if (end < 0) return;
        let packet;
        try { packet = JSON.parse(buffer.slice(0, end)); } catch { return finish(fault('BRIDGE_PROTOCOL', 'Invalid Bridge response')); }
        if (packet.error) return finish(fault(packet.error.code, packet.error.message));
        finish(null, packet.result);
      });
      const sendRequest = () => socket.write(JSON.stringify({ id: randomUUID(), token: this.control.token, method, params }) + '\n');
      socket.once('connect', sendRequest);
    });
  }
  async acquire() {
    await this.rpc('lease.acquire', { leaseId: this.leaseId });
    this.ready = true;
    this.lastHeartbeat = Date.now();
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => void this.heartbeat(), Math.max(1000, Math.floor(heartbeatTimeoutMs / 3)));
    this.heartbeatTimer.unref();
  }
  async heartbeat() {
    if (!this.ready || this.stopping || this.disabled) return;
    try {
      await this.rpc('lease.heartbeat', { leaseId: this.leaseId });
      this.lastHeartbeat = Date.now();
    } catch {
      this.ready = false;
      this.scheduleRecovery();
    }
  }
  scheduleRecovery() {
    if (this.stopping || this.disabled || this.starting || this.recoverTimer) return;
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null;
      void this.ensure().catch(() => this.scheduleRecovery());
    }, 150);
    this.recoverTimer.unref();
  }
  spawnBridge() {
    const bridgeArgs = [new URL('./bridge-process.mjs', import.meta.url).pathname,
      '--runtime', runtime, '--endpoint', this.control.endpoint, '--token', this.control.token,
      '--heartbeat-timeout-ms', String(heartbeatTimeoutMs), '--transport', transport];
    const child = transport === 'ipc'
      ? fork(bridgeArgs[0], bridgeArgs.slice(1), { cwd: new URL('.', import.meta.url).pathname, env: process.env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      : spawn(process.execPath, bridgeArgs, { cwd: new URL('.', import.meta.url).pathname, env: process.env, detached: true, stdio: 'ignore' });
    this.child = child;
    if (transport === 'ipc') {
      child.on('message', (packet) => {
        if (packet?.type !== 'response') return;
        const job = this.pendingIpc.get(packet.id);
        if (!job) return;
        this.pendingIpc.delete(packet.id);
        clearTimeout(job.timer);
        if (packet.error) job.reject(fault(packet.error.code, packet.error.message));
        else job.resolve(packet.result);
      });
    }
    child.once('exit', () => {
      if (this.child === child) this.child = null;
      this.ready = false;
      this.scheduleRecovery();
    });
    if (transport !== 'ipc') child.unref();
    return child;
  }
  async waitForBridge() {
    const deadline = Date.now() + 5000;
    let lastError;
    while (Date.now() < deadline) {
      try { return await this.rpc('hello', {}, 600); }
      catch (error) { lastError = error; await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    throw lastError || fault('BRIDGE_UNAVAILABLE');
  }
  async healthy() {
    try {
      await this.rpc('hello', {}, 500);
      return true;
    } catch (error) {
      this.probeError = error;
      return false;
    }
  }
  async ensure() {
    if (this.disabled) return this.status();
    if (this.starting) return this.starting;
    this.starting = (async () => {
      try {
        const statePath = join(runtime, 'bridge.json');
        let ready = await this.healthy();
        if (!ready) {
          // Nothing listening on a Unix socket or named pipe refuses the
          // connection at once, so skip the full retry loop and start a Bridge.
          // Only an endpoint that accepts but does not answer gets the grace
          // period, for another controller's Bridge that is still starting.
          const noListener = this.control.transport === 'ipc' || ['ENOENT', 'ECONNREFUSED'].includes(this.probeError?.sysCode);
          if (!noListener) {
            try { await this.waitForBridge(); ready = true; } catch {}
          }
          if (!ready) {
            // IPC health is authoritative. A detached process can legitimately
            // be invisible to a PID probe in a managed macOS execution context.
            rmSync(statePath, { force: true });
            this.spawnBridge();
            await this.waitForBridge();
          }
        }
        await this.acquire();
        return this.status();
      } finally { this.starting = null; }
    })();
    return this.starting;
  }
  async call(method, params = {}) {
    this.disabled = false;
    await this.ensure();
    return this.rpc(method, params);
  }
  async status() {
    let remote;
    try { remote = await this.rpc('status'); }
    catch { remote = { running: false, problem: 'BRIDGE_UNAVAILABLE', origin: null, devices: [], pending: [], threads: [] }; }
    let state = null;
    try { state = JSON.parse(readFileSync(join(runtime, 'bridge.json'), 'utf8')); } catch {}
    return {
      ...remote,
      bridge: {
        running: !!state && this.ready,
        pid: state?.pid ?? null,
        instanceId: state?.instanceId ?? null,
        lastHeartbeat: this.lastHeartbeat,
        heartbeatTimeoutMs,
      },
    };
  }
  async restart() {
    this.disabled = false;
    let oldPid = null;
    try { oldPid = JSON.parse(readFileSync(join(runtime, 'bridge.json'), 'utf8')).pid; } catch {}
    try { await this.rpc('shutdown', {}, 1500); } catch {}
    this.ready = false;
    // Wait for the old instance to release its lock so the replacement can
    // bind the same endpoint without racing it.
    if (Number.isInteger(oldPid) && oldPid > 0) {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && pidAlive(oldPid)) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return this.ensure();
  }
  async exit() {
    this.disabled = true;
    this.stopping = true;
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.recoverTimer);
    try { await this.rpc('lease.release', { leaseId: this.leaseId }, 1000); } catch {}
    try { await this.rpc('shutdown', {}, 1500); } catch {}
    this.ready = false;
  }
  async close() {
    this.stopping = true;
    clearInterval(this.heartbeatTimer);
    clearTimeout(this.recoverTimer);
    try { await this.rpc('lease.release', { leaseId: this.leaseId }, 1000); } catch {}
    this.ready = false;
  }
}
const sidecar = new ExternalBridgeSupervisor();

const html = (view) =>
  readFileSync(new URL('./ui/panel.html', import.meta.url), 'utf8')
    .replace('<!--__QRCODE__-->', () => readFileSync(new URL('./ui/vendor/qrcode.js', import.meta.url), 'utf8'))
    .replaceAll('__VIEW__', view);
const resources = new Map([
  [UI + 'panel', { view: 'panel', name: 'Codex LAN Companion' }],
  [UI + 'thread', { view: 'thread', name: 'Codex LAN Companion · 会话面板' }],
]);
const entry = (type) => ({ 'openai/ui': { entrypoints: [{ type }] } });

const tools = [
  {
    name: 'lan_companion_panel',
    description: 'Open the Codex LAN Companion sidebar to pair a phone and manage devices.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { resourceUri: UI + 'panel', visibility: ['app'] }, ...entry('global') },
  },
  {
    name: 'lan_companion_thread',
    description: 'Open the Codex LAN Companion panel for tasks that continue on a phone.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { resourceUri: UI + 'thread', visibility: ['app'] }, ...entry('thread') },
  },
];
function management(name, description, properties, required, run, readOnly = false) {
  tools.push({
    name,
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: readOnly },
    _meta: { ui: { visibility: ['app'] } },
    run,
  });
}
const state = async () => { if (!sidecar.disabled) await sidecar.ensure(); return sidecar.status(); };
management(
  'lan_status',
  'Network state, pending pairings, paired devices and phone tasks.',
  {},
  [],
  async () => {
    let configError = null;
    try {
      loadConfig();
    } catch (e) {
      configError = { code: e.code, message: e.message };
    }
    return { ...(await state()), configError };
  },
  true,
);
management('lan_bridge_restart', 'Restart the external LAN Bridge process.', {}, [], () => sidecar.restart());
management('lan_bridge_exit', 'Stop the external LAN Bridge process and disable automatic restart.', {}, [], async () => { await sidecar.exit(); return { stopped: true }; });
management('lan_gateway_start', 'Turn on phone access. Starts the listener and the App Server for phone tasks.', {}, [], () => sidecar.call('gateway.start'));
management('lan_gateway_stop', 'Turn off phone access and revoke every paired device. Running tasks continue.', {}, [], () => sidecar.call('gateway.stop'));
management(
  'lan_pairing_create',
  'Register the SHA-256 digest of a pairing secret generated in the panel. The link itself never leaves the Mac panel.',
  { digest: { type: 'string', pattern: '^[0-9a-f]{64}$' }, access: { type: 'string', enum: ['read', 'control'] }, threadId: { type: 'string' } },
  ['digest', 'access'],
  (a) => {
    if (!isDigest(a.digest)) throw fault('INVALID_DIGEST');
    if (!isAccess(a.access)) throw fault('INVALID_ACCESS');
    if (a.threadId !== undefined && !isId(a.threadId)) throw fault('INVALID_THREAD');
    return sidecar.call('pairing.create', a);
  },
);
management(
  'lan_pairing_cancel',
  'Invalidate the outstanding pairing ticket.',
  { digest: { type: 'string', pattern: '^[0-9a-f]{64}$' } },
  ['digest'],
  (a) => {
    if (!isDigest(a.digest)) throw fault('INVALID_DIGEST');
    return sidecar.call('pairing.cancel', a);
  },
);
management(
  'lan_pairing_confirm',
  'Approve a phone that redeemed a pairing link by typing the six-digit code shown on that phone.',
  { id: { type: 'string' }, code: { type: 'string', pattern: '^[0-9]{6}$' } },
  ['id', 'code'],
  (a) => {
    if (!isId(a.id)) throw fault('INVALID_ID');
    if (typeof a.code !== 'string' || !/^\d{6}$/.test(a.code)) throw fault('INVALID_CODE');
    return sidecar.call('pairing.confirm', a);
  },
);
management(
  'lan_pairing_reject',
  'Reject a phone waiting for approval.',
  { id: { type: 'string' } },
  ['id'],
  (a) => {
    if (!isId(a.id)) throw fault('INVALID_ID');
    return sidecar.call('pairing.reject', a);
  },
);
management('lan_devices', 'List paired phones.', {}, [], () => sidecar.call('devices.list'), true);
management(
  'lan_device_revoke',
  'Revoke a paired phone immediately.',
  { id: { type: 'string' } },
  ['id'],
  (a) => {
    if (!isId(a.id)) throw fault('INVALID_ID');
    return sidecar.call('devices.revoke', a);
  },
);
management('lan_threads', 'List the tasks created for phones.', {}, [], () => sidecar.call('threads.list'), true);
management(
  'lan_thread_create',
  'Create an empty task in the configured workspace for a phone to start.',
  { title: { type: 'string', minLength: 1, maxLength: 60 } },
  ['title'],
  (a) => sidecar.call('threads.create', a),
);
const byName = new Map(tools.map((t) => [t.name, t]));

const ok = (value) => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  structuredContent: value,
});
const fail = (code, message) => ({
  isError: true,
  content: [{ type: 'text', text: message }],
  structuredContent: { error: code, message },
});
const errors = {
  UNKNOWN_TOOL: [-32602, 'Unknown tool'],
  UNKNOWN_RESOURCE: [-32602, 'Unknown resource'],
  NOT_ALLOWED: [-32602, 'This tool accepts no arguments'],
  BAD_REQUEST: [-32600, 'Invalid request'],
  UNKNOWN_METHOD: [-32601, 'Method not found'],
  NOT_READY: [-32002, 'Server not initialized'],
};
let initialized = false;

async function handle(message) {
  const { id, method, params = {} } = message;
  if (id === undefined) {
    if (method === 'notifications/initialized') initialized = true;
    return null;
  }
  const error = (code) => ({ jsonrpc: '2.0', id, error: { code: errors[code][0], message: errors[code][1] } });
  const result = (value) => ({
    jsonrpc: '2.0',
    id,
    result: { resultType: 'complete', ...value },
  });
  if (method === 'initialize' || method === 'server/discover') {
    if (method === 'initialize') {
      initialized = true;
      return result({
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities,
        serverInfo,
      });
    }
    initialized = true;
    return result({
      ttlMs: 0,
      cacheScope: 'private',
      supportedVersions: ['2026-07-28'],
      capabilities,
      _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
    });
  }
  if (!initialized) return error('NOT_READY');
  if (method === 'ping') return result({});
  if (method === 'tools/list')
    return result({
      tools: tools.map(({ run, ...tool }) => tool),
    });
  if (method === 'resources/list')
    return result({
      resources: [...resources].map(([uri, r]) => ({ uri, name: r.name, mimeType: MIME })),
    });
  if (method === 'resources/read') {
    const resource = resources.get(params.uri);
    return resource
      ? result({
          contents: [
            {
              uri: params.uri,
              mimeType: MIME,
              text: html(resource.view),
              _meta: { ui: { permissions: { clipboardWrite: {} } } },
            },
          ],
        })
      : error('UNKNOWN_RESOURCE');
  }
  if (method === 'tools/call') {
    const tool = byName.get(params.name);
    if (!tool) return error('UNKNOWN_TOOL');
    // Entry points only open the panel. They accept no arguments and return no data.
    if (!tool.run || !tool.inputSchema.required?.length) {
      if (Object.keys(params.arguments ?? {}).length) return error('NOT_ALLOWED');
      if (!tool.run) return result(ok({ opened: true }));
    }
    try {
      return result(ok(await tool.run(params.arguments ?? {})));
    } catch (e) {
      return result(fail(e.code ?? 'SIDECAR_ERROR', e.message));
    }
  }
  return error('UNKNOWN_METHOD');
}

function send(message) {
  if (message) process.stdout.write(JSON.stringify(message) + '\n');
}
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    if (!message || typeof message !== 'object' || typeof message.method !== 'string') {
      if (message?.id !== undefined)
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32600, message: 'Invalid request' } });
      continue;
    }
    handle(message).then(send, (e) => {
      if (message.id !== undefined)
        send({ jsonrpc: '2.0', id: message.id, error: { code: -32603, message: 'Internal error' } });
      process.stderr.write(`[lan-companion] ${e.message}\n`);
    });
  }
});

let closing = null;
const shutdown = () =>
  (closing ??= (async () => {
    await sidecar.close();
    process.exit(0);
  })());
process.stdin.on('end', shutdown);
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
