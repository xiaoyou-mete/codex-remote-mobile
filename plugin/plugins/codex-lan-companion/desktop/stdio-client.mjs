import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';

export const approvalMethods = new Set([
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
  'item/tool/requestUserInput',
]);

export class RpcError extends Error {
  constructor(code, message = 'App Server request failed', data) {
    super(`${message} (${code})`);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

// Preserve the host's original bytes, including CRLF and non-JSON messages.
// Backpressure applies to the native peer. No browser is on that write path.
async function pump(input, output, inspect) {
  let parts = [];
  for await (const chunk of input) {
    let pos = 0;
    while (pos < chunk.length) {
      const end = chunk.indexOf(10, pos);
      if (end === -1) {
        parts.push(chunk.subarray(pos));
        break;
      }
      const slice = chunk.subarray(pos, end + 1);
      const raw = parts.length ? Buffer.concat([...parts, slice]) : slice;
      parts = [];
      pos = end + 1;
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {}
      if (message && inspect(message)) continue;
      if (!output.write(raw)) await once(output, 'drain');
    }
  }
  if (parts.length) output.write(Buffer.concat(parts));
  output.end();
}

// A logical client INSIDE an explicitly launched JSON-RPC stdio transport.
// There is only one protocol handshake and one owner. Never attach to an
// external process, copy its descriptors, or send a second initialize.
export class StdioClient extends EventEmitter {
  hostSubscription = true;
  initialized = false;
  #prefix = 'bridge-' + randomUUID() + '-';
  #next = 0;
  #calls = new Map();
  #grants = new Set();
  #live = new Map();
  #input;
  #closed = false;
  #handshake;
  #welcomed = false;
  #published = false;

  constructor({ desktopInput, desktopOutput, serverInput, serverOutput }) {
    super();
    this.#input = serverInput;
    const inspect = (message, fromServer) => {
      try {
        return fromServer ? this.#fromServer(message) : this.#fromDesktop(message);
      } catch {
        // A faulty subscriber must not swallow a desktop frame. Invalidate
        // the bridge, but keep forwarding the host's own traffic.
        this.#disconnect();
        return false;
      }
    };
    this.forwarding = Promise.all([
      pump(desktopInput, serverInput, (m) => inspect(m, false)).finally(() => this.#disconnect()),
      pump(serverOutput, desktopOutput, (m) => inspect(m, true)).finally(() => this.#disconnect()),
    ]);
  }
  // Arm observation only for an explicit selection, before issuing any
  // read RPCs. Existing requests from before selection are not reconstructible.
  watch(id) {
    this.#grants.add(id);
  }
  unwatch(id) {
    this.#grants.delete(id);
    for (const [key, req] of this.#live) if (req.threadId === id) this.#live.delete(key);
  }
  #fromDesktop(m) {
    if (m.method === 'initialize' && m.id != null) this.#handshake = m.id;
    if (m.method === 'initialized' || (this.#welcomed && m.method && m.method !== 'initialize'))
      this.#published = true;
    if (!m.method && m.id != null && this.#live.has(m.id)) {
      const { threadId } = this.#live.get(m.id);
      this.#live.delete(m.id);
      this.emit('hostAnswer', { id: m.id, threadId });
    }
    this.#ready();
    return false;
  }
  #ready() {
    if (!this.#closed && !this.initialized && this.#welcomed && this.#published) {
      this.initialized = true;
      this.emit('ready');
    }
  }
  #fromServer(m) {
    if (!m.method) {
      if (typeof m.id === 'string' && m.id.startsWith(this.#prefix)) {
        const pending = this.#calls.get(m.id);
        if (pending) {
          this.#calls.delete(m.id);
          clearTimeout(pending.timer);
          if (m.error) pending.reject(new RpcError(m.error.code, m.error.message, m.error.data));
          else pending.resolve(m.result);
        }
        // Timed-out responses also belong to this client, never the UI.
        return true;
      }
      if (m.id != null && m.id === this.#handshake && m.result) {
        this.#welcomed = true;
        this.#ready();
      }
      return false;
    }
    const p = m.params ?? {};
    if (!this.initialized || !this.#grants.has(p.threadId)) return false;
    if (m.id != null) {
      if (approvalMethods.has(m.method)) {
        this.#live.set(m.id, { threadId: p.threadId, turnId: p.turnId, itemId: p.itemId });
        this.emit('serverRequest', m);
      }
    } else {
      for (const [id, req] of this.#live) {
        if (req.threadId !== p.threadId) continue;
        if (
          (m.method === 'serverRequest/resolved' && p.requestId === id) ||
          (m.method === 'turn/completed' && p.turn?.id === req.turnId) ||
          (m.method === 'item/completed' && p.turnId === req.turnId && p.item?.id === req.itemId) ||
          m.method === 'thread/closed' ||
          (m.method === 'thread/status/changed' && ['idle', 'notLoaded'].includes(p.status?.type))
        )
          this.#live.delete(id);
      }
      this.emit('notification', m);
    }
    return false;
  }
  async request(method, params = {}, timeout = 12000) {
    if (!this.initialized || !this.#input.writable) throw Error('NOT_CONNECTED');
    const id = this.#prefix + ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(Error('TIMEOUT ' + method));
      }, timeout);
      this.#calls.set(id, { resolve, reject, timer });
      this.#input.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  respond(id, result) {
    if (!this.initialized || !this.#input.writable || !this.#live.delete(id))
      throw Object.assign(Error('APPROVAL_NOT_PENDING'), { status: 409, code: 'APPROVAL_NOT_PENDING' });
    this.#input.write(JSON.stringify({ id, result }) + '\n');
  }
  #disconnect() {
    if (this.#closed) return;
    this.#closed = true;
    this.initialized = false;
    for (const pending of this.#calls.values()) {
      clearTimeout(pending.timer);
      pending.reject(Error('DISCONNECTED'));
    }
    this.#calls.clear();
    this.#live.clear();
    this.#grants.clear();
    for (const notify of this.rawListeners('disconnected')) {
      try {
        notify.call(this);
      } catch {
        /* continue revoking the other listeners */
      }
    }
  }
}
