import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { itemView } from './bridge.mjs';

const binary =
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const failure = (code, status = 502) => Object.assign(new Error(code), { code, status });

// This process never joins the desktop's thread. Its apparent turn status is
// not authoritative. Queue submission requires a separate local opt-in.
export class DesktopReader extends EventEmitter {
  constructor({ queue = false, home = homedir(), codexHome } = {}) {
    super();
    this.home = home;
    this.codexHome = codexHome;
    this.queue = queue;
  }
  initialized = false;
  pending = new Map();
  next = 0;
  async connect() {
    const { PATH, TMPDIR, LANG } = process.env;
    const child = (this.child = spawn(binary, ['app-server', '--stdio'], {
      cwd: this.home,
      env: { PATH, HOME: this.home, TMPDIR, LANG, CODEX_HOME: this.codexHome },
      stdio: ['pipe', 'pipe', 'ignore'],
    }));
    this.closed = new Promise((resolve) => child.once('close', resolve));
    const disconnect = () => {
      for (const entry of this.pending.values()) entry.reject(failure('DISCONNECTED'));
      this.pending.clear();
      if (this.initialized) {
        this.initialized = false;
        this.emit('disconnected');
      }
    };
    child.on('error', disconnect);
    child.stdin.on('error', disconnect);
    child.once('close', disconnect);
    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (!msg || msg.method) return;
      const entry = this.pending.get(msg.id);
      if (msg.error) entry?.reject(failure('READ_FAILED'));
      else entry?.resolve(msg.result);
    });
    await once(child, 'spawn');
    await this.request('initialize', {
      clientInfo: { name: 'codex_bridge_reader', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    child.stdin.write('{"method":"initialized"}\n');
    this.initialized = true;
  }

  async request(method, params) {
    if (
      !['initialize', 'thread/read', 'thread/items/list'].includes(method) &&
      !(this.queue && method === 'thread/queue/add')
    )
      throw failure('READ_ONLY', 403);
    if (!this.child?.stdin.writable) throw failure('DISCONNECTED');
    const id = ++this.next;
    const timer = setTimeout(() => this.pending.get(id)?.reject(failure('READ_TIMEOUT')), 12000);
    try {
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  async close() {
    if (!this.child) return;
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill('SIGTERM'), 1500);
    const force = setTimeout(() => this.child.kill('SIGKILL'), 3500);
    await this.closed;
    clearTimeout(timer);
    clearTimeout(force);
  }
}

export class DesktopSnapshots extends EventEmitter {
  snapshotOnly = true;
  constructor(client, threadId) {
    super();
    this.client = client;
    this.readOnly = !client.queue;
    this.threadId = threadId;
    this.threads = new Set();
  }
  async attachThread(id) {
    if (id !== this.threadId) throw failure('NOT_SHARED', 404);
    if (this.thread) return this.thread;
    const { thread } = await this.client.request('thread/read', { threadId: id, includeTurns: false });
    if (thread.id !== id) throw failure('THREAD_MISMATCH');
    this.thread = {
      id,
      name: thread.name,
      preview: thread.preview?.slice(0, 120),
      readOnly: this.readOnly,
      snapshotOnly: true,
    };
    this.threads.add(id);
    return this.thread;
  }
  async listThreads() {
    return [await this.attachThread(this.threadId)];
  }
  async enqueue(id, text) {
    if (this.readOnly) throw failure('READ_ONLY', 403);
    if (id !== this.threadId || !this.threads.has(id)) throw failure('NOT_SHARED', 404);
    if (typeof text !== 'string' || !text.trim() || text.length > 20000)
      throw failure('INVALID_MESSAGE', 400);
    const result = await this.client.request('thread/queue/add', {
      threadId: id,
      clientUserMessageId: randomUUID(),
      input: [{ type: 'text', text, text_elements: [] }],
    });
    if (!result.queuedSubmission) throw failure('QUEUE_UNCONFIRMED');
    return { queued: true };
  }
  async snapshot(id) {
    const thread = await this.attachThread(id);
    // Coalesce concurrent browser refreshes and limit the load on a long thread.
    if (!this.inflight && (!this.last || Date.now() - this.last.sampledAt >= 1500)) {
      this.inflight = this.#sample(thread).finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight ?? this.last;
  }
  async #sample(thread) {
    const { data } = await this.client.request('thread/items/list', {
      threadId: thread.id,
      limit: 36,
      sortDirection: 'desc',
    });
    const groups = new Map();
    for (const { turnId, item } of data.reverse()) {
      const view = itemView(item);
      if (!view || !turnId) continue;
      if (!groups.has(turnId)) groups.set(turnId, { id: turnId, items: [] });
      groups.get(turnId).items.push(view);
    }
    this.last = {
      thread,
      turns: [...groups.values()],
      sampledAt: Date.now(),
      readOnly: this.readOnly,
      snapshotOnly: true,
    };
    return this.last;
  }
}
