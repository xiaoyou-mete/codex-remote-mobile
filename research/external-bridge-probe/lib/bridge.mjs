import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { approvalMethods } from './app-server-stdio.mjs';

const fault = (code, status = 409) => Object.assign(new Error(code), { code, status });
const input = (text) => {
  if (typeof text !== 'string' || !text.trim() || text.length > 20000)
    throw fault('INVALID_MESSAGE', 400);
  return [{ type: 'text', text, text_elements: [] }];
};
const summary = ({ id, name, preview, status }) => ({
  id,
  name,
  preview: preview?.slice(0, 160),
  status,
});

// The public event schema never contains raw server requests or account metadata.
export function itemView(i) {
  if (!i?.id) return;
  const base = { id: i.id, type: i.type, status: i.status };
  switch (i.type) {
    case 'agentMessage':
    case 'plan':
      return { ...base, text: i.text };
    case 'userMessage':
      return {
        ...base,
        text: i.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n'),
      };
    case 'commandExecution':
      return {
        ...base,
        command: i.command,
        exitCode: i.exitCode,
        output: i.aggregatedOutput?.slice(-16000),
      };
    case 'fileChange':
      return {
        ...base,
        changes: i.changes?.map(({ path, diff, kind }) => ({
          path,
          diff,
          kind: kind?.type,
          movePath: kind?.movePath,
        })),
      };
    case 'mcpToolCall':
      return { ...base, tool: i.tool };
  }
}

function choices(method, p, file) {
  const command = method === 'item/commandExecution/requestApproval';
  const patch = method === 'item/fileChange/requestApproval';
  if (!p.itemId || !p.turnId || (!command && !patch) || (command && p.kind !== 'command')) return [];
  const full = command
    ? p.command &&
      p.cwd &&
      !p.networkApprovalContext &&
      !p.additionalPermissions &&
      (!p.environmentId || p.environmentId === 'local')
    : !p.grantRoot &&
      file?.changes?.length &&
      file.changes.every(
        (c) => c.path && c.diff && !c.movePath && ['add', 'update', 'delete'].includes(c.kind),
      );
  const allowed = p.availableDecisions ?? ['decline', 'accept'];
  return ['decline', 'cancel', 'accept'].filter(
    (d) => Array.isArray(allowed) && allowed.includes(d) && (d === 'decline' || full),
  );
}

export class CodexBridge extends EventEmitter {
  constructor(client, { threadIds } = {}) {
    super();
    this.client = client;
    this.scope = new Set(threadIds);
    this.threads = new Set();
    this.joining = new Map();
    this.requests = new Map();
    this.files = new Map();
    this.sequence = 0;
    client.on('notification', (m) => this.#receive(m));
    client.on('serverRequest', (m) => this.#receive(m));
    client.on('hostAnswer', ({ id, threadId }) => {
      if (this.requests.get(id)?.card.threadId === threadId) this.#remove(id, 'expired');
      const job = this.joining.get(threadId);
      if (job) job.early = job.early.filter((m) => m.id !== id);
    });
    client.on('disconnected', () => {
      this.threads.clear();
      this.joining.clear();
      this.requests.clear();
      this.files.clear();
      this.#publish('connection.disconnected', {});
    });
    client.on('ready', () => this.#publish('connection.ready', {}));
  }

  #publish(type, data) {
    const event = { seq: ++this.sequence, type, at: Date.now(), ...data };
    this.emit('event', event);
    this.emit(type, event);
  }

  async listLoadedThreads() {
    if (!this.scope.size) return [];
    const ids = new Set();
    let cursor;
    do {
      const page = await this.client.request('thread/loaded/list', { limit: 100, cursor });
      for (const id of page.data) if (this.scope.has(id)) ids.add(id);
      cursor = page.nextCursor;
    } while (cursor && ids.size !== this.scope.size);
    return [...ids];
  }

  async #read(threadId) {
    const { thread } = await this.client.request('thread/read', { threadId, includeTurns: false });
    if (thread.id !== threadId) throw fault('THREAD_MISMATCH');
    return summary(thread);
  }

  async listThreads() {
    return Promise.all((await this.listLoadedThreads()).map((id) => this.#read(id)));
  }

  #check(id) {
    if (!this.threads.has(id)) throw fault('NOT_ATTACHED');
  }

  async attachThread(threadId) {
    if (!this.scope.has(threadId)) throw fault('THREAD_NOT_LOADED', 404);
    if (this.threads.has(threadId)) return this.#read(threadId);
    if (this.joining.has(threadId)) return this.joining.get(threadId).promise;
    // App Server can replay pending requests before the resume response.
    const job = { early: [] };
    this.joining.set(threadId, job);
    job.promise = this.#join(threadId, job).finally(() => {
      if (this.joining.get(threadId) === job) {
        this.joining.delete(threadId);
        if (!this.threads.has(threadId)) this.client.unwatch?.(threadId);
      }
    });
    return job.promise;
  }

  async #join(threadId, job) {
    // A stdio adapter already shares the host's subscription. Resuming here
    // would change the owner's subscription and could replay requests.
    if (this.client.hostSubscription) {
      job.resuming = true;
      this.client.watch(threadId);
    }
    if (!(await this.listLoadedThreads()).includes(threadId)) throw fault('THREAD_NOT_LOADED', 404);
    const before = await this.#read(threadId);
    if (!['active', 'idle'].includes(before.status.type)) throw fault('THREAD_UNAVAILABLE');
    job.resuming = true;
    const { thread } = this.client.hostSubscription
      ? { thread: before }
      : await this.client.request('thread/resume', { threadId, excludeTurns: true });
    if (thread.id !== threadId || this.joining.get(threadId) !== job) throw fault('THREAD_MISMATCH');
    this.threads.add(threadId);
    this.#publish('thread.attached', { threadId, status: thread.status });
    for (const message of job.early) this.#receive(message);
    return summary(thread);
  }

  async snapshot(threadId) {
    this.#check(threadId);
    const thread = await this.#read(threadId);
    const { data } = await this.client.request('thread/turns/list', {
      threadId,
      limit: 8,
      sortDirection: 'desc',
      itemsView: 'full',
      deferImages: true,
    });
    return {
      thread,
      turns: data
        .reverse()
        .map((t) => ({ id: t.id, status: t.status, items: t.items.map(itemView).filter(Boolean) })),
      approvals: this.pendingApprovals(threadId),
    };
  }

  async sendMessage(threadId, text) {
    this.#check(threadId);
    const { turn } = await this.client.request('turn/start', { threadId, input: input(text) });
    return { turnId: turn.id };
  }

  async steer(threadId, expectedTurnId, text) {
    this.#check(threadId);
    if (typeof expectedTurnId !== 'string' || !expectedTurnId) throw fault('INVALID_TURN', 400);
    const result = await this.client.request('turn/steer', {
      threadId,
      expectedTurnId,
      input: input(text),
    });
    return { turnId: result.turnId };
  }

  async interrupt(threadId, turnId) {
    this.#check(threadId);
    if (typeof turnId !== 'string' || !turnId) throw fault('INVALID_TURN', 400);
    await this.client.request('turn/interrupt', { threadId, turnId });
    return { turnId };
  }

  pendingApprovals(threadId) {
    this.#check(threadId);
    return [...this.requests.values()].filter((r) => r.card.threadId === threadId).map((r) => r.card);
  }

  decideApproval(requestId, decision) {
    const entry = [...this.requests.values()].find((r) => r.card.requestId === requestId);
    if (!entry || entry.card.sent) throw fault('APPROVAL_NOT_PENDING');
    const { card, id } = entry;
    this.#check(card.threadId);
    if (!card.decisions.includes(decision)) throw fault('INVALID_DECISION', 400);
    // Reserve synchronously. Keep the mapping until the original server resolves it.
    card.sent = true;
    this.client.respond(id, { decision });
    this.#publish('approval.sent', { requestId, threadId: card.threadId, decision });
    return { requestId, sent: true };
  }

  #remove(id, reason) {
    const { card } = this.requests.get(id);
    this.requests.delete(id);
    this.#publish('approval.' + reason, { threadId: card.threadId, requestId: card.requestId });
  }

  #clear(threadId, turnId) {
    for (const [id, { card }] of this.requests)
      if (card.threadId === threadId && (!turnId || card.turnId === turnId)) this.#remove(id, 'expired');
    for (const [key, f] of this.files)
      if (f.threadId === threadId && (!turnId || f.turnId === turnId)) this.files.delete(key);
  }

  #receive(m) {
    const p = m.params ?? {},
      { threadId, turnId, itemId } = p;
    if (!threadId) return;
    if (!this.threads.has(threadId)) {
      const job = this.joining.get(threadId);
      if (job?.resuming) job.early.push(m);
      return;
    }
    const base = { threadId, turnId, itemId };
    const key = JSON.stringify([threadId, turnId, itemId ?? p.item?.id]);
    if (m.id != null) {
      if (!approvalMethods.has(m.method) || this.requests.has(m.id)) return;
      const file = this.files.get(key)?.file;
      const card = {
        ...base,
        requestId: randomUUID(),
        method: m.method,
        createdAt: Date.now(),
        command: p.command,
        reason: p.reason,
        cwd: p.cwd,
        changes: file?.changes,
        decisions: choices(m.method, p, file),
        sent: false,
      };
      this.requests.set(m.id, { id: m.id, card });
      this.#publish('approval.pending', { ...card });
      return;
    }
    switch (m.method) {
      case 'serverRequest/resolved':
        if (this.requests.get(p.requestId)?.card.threadId === threadId)
          this.#remove(p.requestId, 'resolved');
        break;
      case 'thread/closed':
        this.#clear(threadId);
        this.threads.delete(threadId);
        this.client.unwatch?.(threadId);
        this.#publish('thread.closed', { threadId });
        break;
      case 'thread/status/changed':
        if (p.status.type === 'idle' || p.status.type === 'notLoaded') this.#clear(threadId);
        this.#publish('thread.status', { threadId, status: p.status });
        break;
      case 'turn/started':
      case 'turn/completed':
        if (m.method === 'turn/completed') this.#clear(threadId, p.turn.id);
        this.#publish(m.method.replace('/', '.'), {
          threadId,
          turnId: p.turn.id,
          status: p.turn.status,
        });
        break;
      case 'item/agentMessage/delta':
      case 'item/commandExecution/outputDelta':
        this.#publish(m.method.includes('agentMessage') ? 'message.delta' : 'command.delta', {
          ...base,
          text: p.delta,
        });
        break;
      case 'item/started':
      case 'item/completed': {
        const item = itemView(p.item);
        if (!item) break;
        if (m.method === 'item/completed') {
          this.files.delete(key);
          for (const [id, { card }] of this.requests)
            if (card.threadId === threadId && card.turnId === turnId && card.itemId === item.id)
              this.#remove(id, 'expired');
        } else if (item.type === 'fileChange') this.files.set(key, { threadId, turnId, file: item });
        this.#publish(m.method.replace('/', '.'), { threadId, turnId, item });
      }
    }
  }
}
