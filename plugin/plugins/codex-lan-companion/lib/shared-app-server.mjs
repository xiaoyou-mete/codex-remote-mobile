import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { readdirSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const desktopBridgeDir = (env = process.env) =>
  env.CODEX_LAN_DESKTOP_BRIDGE_DIR || join(env.HOME || homedir(), '.codex-lan', 'desktop-bridge');

const notReady = (message = 'Desktop bridge is not running') =>
  Object.assign(new Error(message), { code: 'DESKTOP_BRIDGE_NOT_READY' });

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function probeHello(path, timeoutMs) {
  return new Promise((resolve) => {
    const socket = createConnection(path);
    let buffer = '';
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(JSON.stringify({ op: 'hello', id: 'probe' }) + '\n'));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      try {
        const message = JSON.parse(buffer.slice(0, end));
        if (message.id === 'probe' && message.op === 'hello') finish(message);
        else finish(null);
      } catch {
        finish(null);
      }
    });
    socket.once('error', () => finish(null));
    socket.once('close', () => finish(null));
  });
}

export async function scanObservers(dir = desktopBridgeDir(), { timeoutMs = 700 } = {}) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { sockets: 0, observers: [] };
  }
  const entries = [];
  for (const name of names) {
    const match = /^observer-(\d+)\.sock$/.exec(name);
    if (match) entries.push({ pid: Number(match[1]), path: join(dir, name) });
  }
  if (!entries.length) return { sockets: 0, observers: [] };
  const observers = await Promise.all(
    entries.map(async (entry) => {
      const hello = await probeHello(entry.path, timeoutMs);
      if (!hello) {
        if (!pidAlive(entry.pid)) {
          try {
            unlinkSync(entry.path);
          } catch {}
        }
        return null;
      }
      return { ...hello, path: entry.path };
    }),
  );
  return { sockets: entries.length, observers: observers.filter(Boolean) };
}

// A logical client connected to the desktop's stdio forwarder over a local
// socket. It joins the desktop's existing App Server session; it never starts,
// restarts or owns the desktop's Codex CLI process.
export class SharedAppServer extends EventEmitter {
  hostSubscription = true;
  initialized = false;
  #socket;
  #hello = null;
  #helloId = 'hello-1';
  #expectHello = null;
  #pending = new Map();
  #next = 0;
  #buffer = '';
  #closed = false;

  constructor(socket) {
    super();
    this.#socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => this.#onData(chunk));
    socket.on('error', () => {});
    socket.on('close', () => this.#disconnect());
  }

  get pid() {
    return this.#hello?.pid ?? null;
  }

  get toolCount() {
    return this.#hello?.tools ?? 0;
  }

  static connect(path, { timeoutMs = 1500 } = {}) {
    return new Promise((resolve, reject) => {
      const socket = createConnection(path);
      const app = new SharedAppServer(socket);
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        app.#expectHello = null;
        if (error) {
          socket.destroy();
          reject(error);
        } else resolve(app);
      };
      const timer = setTimeout(() => finish(notReady('Desktop bridge hello timed out')), timeoutMs);
      app.#expectHello = (hello) => {
        if (hello.op !== 'hello' || hello.host !== true || hello.ready !== true) {
          finish(notReady('Desktop App Server is not ready'));
          return;
        }
        app.#hello = hello;
        app.initialized = true;
        finish();
      };
      socket.once('connect', () => {
        try {
          socket.write(JSON.stringify({ op: 'hello', id: app.#helloId }) + '\n');
        } catch (error) {
          finish(notReady(error.message));
        }
      });
      socket.once('error', () => finish(notReady()));
      socket.once('close', () => {
        if (!app.initialized) finish(notReady('Desktop bridge closed'));
      });
    });
  }

  #onData(chunk) {
    this.#buffer += chunk;
    let end;
    while ((end = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, end).trim();
      this.#buffer = this.#buffer.slice(end + 1);
      if (!line) continue;
      let packet;
      try {
        packet = JSON.parse(line);
      } catch {
        continue;
      }
      if (!packet || typeof packet !== 'object') continue;
      if (this.#expectHello && packet.id === this.#helloId && packet.op === 'hello') {
        const expect = this.#expectHello;
        this.#expectHello = null;
        expect(packet);
        continue;
      }
      if (packet.event) {
        this.#event(packet);
        continue;
      }
      if (packet.id !== undefined) {
        const pending = this.#pending.get(packet.id);
        if (!pending) continue;
        this.#pending.delete(packet.id);
        clearTimeout(pending.timer);
        if (packet.error) {
          const error = new Error(packet.error.message || 'App Server request failed');
          error.code = packet.error.code;
          pending.reject(error);
        } else pending.resolve(packet.result);
      }
    }
  }

  #event(packet) {
    if (packet.event === 'serverRequest') this.emit('serverRequest', packet.message);
    else if (packet.event === 'notification') this.emit('notification', packet.message);
    else if (packet.event === 'hostAnswer') this.emit('hostAnswer', packet.data);
    else if (packet.event === 'state' || packet.event === 'ready') {
      const was = this.initialized;
      if (packet.op === 'hello') this.#hello = packet;
      this.initialized = !!packet.ready;
      if (this.initialized && !was) this.emit('ready');
    } else if (packet.event === 'disconnected') this.#disconnect();
  }

  #send(packet) {
    if (this.#closed || this.#socket.destroyed || !this.#socket.writable) {
      throw new Error('Desktop App Server is not connected');
    }
    this.#socket.write(JSON.stringify(packet) + '\n');
  }

  request(method, params = {}, { timeoutMs = 15000 } = {}) {
    if (!this.initialized || this.#closed) {
      return Promise.reject(new Error('App Server is not connected'));
    }
    return new Promise((resolve, reject) => {
      const id = 'req-' + ++this.#next;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs + 1500);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#send({ op: 'request', id, method, params, timeoutMs });
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  respond(requestId, result) {
    try {
      this.#send({ op: 'respond', requestId, result });
    } catch {}
  }

  watch(threadId) {
    try {
      this.#send({ op: 'watch', threadId });
    } catch {}
  }

  unwatch(threadId) {
    try {
      this.#send({ op: 'unwatch', threadId });
    } catch {}
  }

  close() {
    this.#disconnect();
  }

  #disconnect() {
    if (this.#closed) return;
    this.#closed = true;
    const wasInitialized = this.initialized;
    this.initialized = false;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Desktop App Server disconnected'));
    }
    this.#pending.clear();
    try {
      this.#socket.destroy();
    } catch {}
    if (wasInitialized || this.#hello) this.emit('disconnected');
  }
}

export async function connectDesktopApp({ dir = desktopBridgeDir(), waitMs = 0, timeoutMs = 1500 } = {}) {
  const deadline = Date.now() + Math.max(0, waitMs);
  for (;;) {
    const { sockets, observers } = await scanObservers(dir);
    if (!sockets) throw notReady();
    const ready = observers
      .filter((observer) => observer.host === true && observer.ready === true)
      .sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
    for (const hello of ready) {
      try {
        const app = await SharedAppServer.connect(hello.path, { timeoutMs });
        return {
          app,
          info: {
            pid: app.pid ?? hello.pid,
            tools: app.toolCount ?? hello.tools,
            startedAt: hello.startedAt,
            path: hello.path,
          },
        };
      } catch {}
    }
    if (Date.now() >= deadline) throw notReady('Desktop Codex App Server is not ready');
    await delay(200);
  }
}
