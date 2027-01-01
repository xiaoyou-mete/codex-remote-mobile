import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';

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

// The plugin owns this App Server: it starts the process, holds the only
// connection and ends it with the plugin. Every notification already arrives
// here, so there is no second client to join and no thread to resume.
export class StdioAppServer extends EventEmitter {
  hostSubscription = true;
  initialized = false;
  #input = null;
  #buffer = '';
  #next = 0;
  #pending = new Map();

  constructor({ command, args = ['app-server', '--listen', 'stdio://'], env = process.env } = {}) {
    super();
    if (!command) throw new TypeError('command is required');
    this.command = command;
    this.args = args;
    this.env = env;
  }

  async connect() {
    if (this.child) throw new Error('Connection already in progress');
    const shell = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(this.command);
    const child = spawn(this.command, this.args, { env: this.env, shell, stdio: ['pipe', 'pipe', 'ignore'] });
    this.child = child;
    this.#input = child.stdin;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => this.#receive(chunk));
    const ended = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
    ended.then((why) => this.#disconnected(why));
    child.once('error', (error) => this.emit('transportError', error));
    try {
      await this.request('initialize', {
        clientInfo: { name: 'codex-lan-companion', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      });
      this.#send({ method: 'initialized' });
      this.initialized = true;
      this.emit('ready');
    } catch (error) {
      if (this.child === child) await this.close();
      throw error;
    }
  }

  request(method, params = {}, { timeoutMs = 15000 } = {}) {
    if (!this.#input?.writable) return Promise.reject(new Error('App Server is not connected'));
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      try {
        this.#send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  respond(requestId, result) {
    this.#send({ id: requestId, result });
  }

  fail(requestId, code, message) {
    this.#send({ id: requestId, error: { code, message } });
  }

  watch() {}
  unwatch() {}

  async close() {
    const child = this.child;
    this.#disconnected({ code: 0, signal: 'SIGTERM' });
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'close');
    child.kill('SIGTERM');
    const killer = setTimeout(() => child.kill('SIGKILL'), 2500);
    await exited;
    clearTimeout(killer);
  }

  #send(message) {
    if (!this.#input?.writable) throw new Error('App Server is not connected');
    this.#input.write(JSON.stringify(message) + '\n');
  }

  #receive(chunk) {
    this.#buffer += chunk;
    let end;
    while ((end = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, end).trim();
      this.#buffer = this.#buffer.slice(end + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.emit('protocolError', new Error('Invalid JSON from App Server'));
        continue;
      }
      if (!message || typeof message !== 'object') continue;
      if (message.method) {
        this.emit(message.id === undefined ? 'notification' : 'serverRequest', message);
        this.emit('message', message);
        continue;
      }
      const pending = this.#pending.get(message.id);
      if (!pending) {
        this.emit('protocolError', new Error(`Unknown JSON-RPC response id ${String(message.id)}`));
        continue;
      }
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error)
        pending.reject(new RpcError(message.error.code, message.error.message, message.error.data));
      else pending.resolve(message.result);
    }
  }

  #disconnected() {
    if (!this.#input) return;
    this.#input = null;
    this.initialized = false;
    for (const [id, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('App Server disconnected'));
      this.#pending.delete(id);
    }
    this.emit('disconnected');
  }
}
