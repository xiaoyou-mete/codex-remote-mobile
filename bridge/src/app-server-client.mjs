import { EventEmitter } from 'node:events';
import { once } from 'node:events';
import WebSocket from 'ws';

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

/** A single long-lived JSON-RPC connection to one Codex App Server. */
export class AppServerClient extends EventEmitter {
  constructor({
    endpoint,
    clientInfo = { name: 'codex-lan-bridge', version: '0.1.0' },
    capabilities = { experimentalApi: true, requestAttestation: false },
    requestTimeoutMs = 15_000,
  } = {}) {
    super();
    if (typeof endpoint !== 'string' || !endpoint) throw new TypeError('endpoint is required');
    this.endpoint = endpoint;
    this.clientInfo = clientInfo;
    this.capabilities = capabilities;
    this.requestTimeoutMs = requestTimeoutMs;
    this.socket = null;
    this.nextId = 0;
    this.pending = new Map();
    this.connected = false;
    this.initialized = false;
  }

  async connect() {
    if (this.initialized) return;
    if (this.socket) throw new Error('Connection already in progress');
    const socket = new WebSocket(this.endpoint, { perMessageDeflate: false, handshakeTimeout: 5_000 });
    this.socket = socket;
    socket.on('error', (error) => this.emit('transportError', error));
    socket.on('close', (code) => {
      if (socket === this.socket) this.#disconnected(code);
    });
    socket.on('message', (data) => {
      if (socket === this.socket) this.#message(data);
    });
    try {
      await once(socket, 'open');
      this.connected = true;
      await this.request('initialize', { clientInfo: this.clientInfo, capabilities: this.capabilities });
      this.#send({ method: 'initialized' });
      this.initialized = true;
      if (this.socket !== socket) throw new Error('Connection closed');
      this.emit('ready');
    } catch (error) {
      if (this.socket === socket) await this.close();
      throw error;
    }
  }

  async close() {
    const socket = this.socket;
    if (!socket) return;
    this.#disconnected(1000);
    if (socket.readyState < WebSocket.CLOSING) socket.close(1000, 'bridge shutdown');
    else if (socket.readyState < WebSocket.CLOSED) socket.terminate();
  }

  request(method, params = {}, { timeoutMs = this.requestTimeoutMs } = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('App Server is not connected'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.#send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** Respond to a server-initiated request such as an approval. */
  respond(requestId, result) {
    if (!Number.isInteger(requestId) && typeof requestId !== 'string') {
      throw new TypeError('requestId must be a JSON-RPC id');
    }
    this.#send({ id: requestId, result });
  }

  fail(requestId, code, message) {
    this.#send({ id: requestId, error: { code, message } });
  }

  #send(message) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN)
      throw new Error('App Server is not connected');
    this.socket.send(JSON.stringify(message));
  }

  #message(data) {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch (error) {
      this.emit('protocolError', error);
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.method) {
      if (message.id !== undefined && message.id !== null) this.emit('serverRequest', message);
      else this.emit('notification', message);
      this.emit('message', message);
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) {
      this.emit('protocolError', new Error(`Unknown JSON-RPC response id ${String(message.id)}`));
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error)
      pending.reject(new RpcError(message.error.code, message.error.message, message.error.data));
    else pending.resolve(message.result);
  }

  #disconnected(code, reason) {
    if (!this.socket) return;
    this.socket = null;
    this.connected = false;
    this.initialized = false;
    this.#rejectPending(new Error(`App Server disconnected (${code}${reason ? `, ${reason}` : ''})`));
    this.emit('disconnected', { code, reason });
  }

  #rejectPending(error) {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}
