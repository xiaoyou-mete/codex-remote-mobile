// A stand-in for `codex app-server`. It speaks line-delimited JSON-RPC on
// stdio and only knows the handful of methods the companion uses.
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';

const threads = new Map();
const approvals = new Map();
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');

function turn(threadId, text) {
  const turnId = 'turn-' + Date.now().toString(36);
  const itemId = 'item-' + turnId;
  send({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } });
  send({
    method: 'item/started',
    params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: '' } },
  });
  if (text.includes('审批')) {
    const id = 1000 + approvals.size;
    approvals.set(id, { threadId, turnId, itemId: 'cmd-' + id });
    send({
      id,
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId,
        turnId,
        itemId: 'cmd-' + id,
        command: '/usr/bin/true',
        cwd: threads.get(threadId).cwd,
        reason: 'fake approval',
        kind: 'command',
        availableDecisions: ['accept', 'decline', 'cancel'],
      },
    });
    return;
  }
  for (const delta of ['你好，', '这是', '手机收到的回复。'])
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta } });
  send({
    method: 'item/completed',
    params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: '你好，这是手机收到的回复。' } },
  });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
}

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const m = JSON.parse(line);
  if (!m.method) {
    // A phone answered an approval: record it and finish the turn.
    const job = approvals.get(m.id);
    if (!job) return;
    approvals.delete(m.id);
    send({ method: 'serverRequest/resolved', params: { threadId: job.threadId, requestId: m.id } });
    send({
      method: 'item/completed',
      params: {
        threadId: job.threadId,
        turnId: job.turnId,
        item: { id: job.itemId, type: 'commandExecution', command: '/usr/bin/true', exitCode: 0, status: 'completed' },
      },
    });
    send({
      method: 'turn/completed',
      params: { threadId: job.threadId, turn: { id: job.turnId, status: 'completed' } },
    });
    return;
  }
  const reply = (result) => m.id !== undefined && send({ id: m.id, result });
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize':
      return reply({ userAgent: 'fake-app-server' });
    case 'thread/start': {
      const id = 't-' + randomUUID();
      threads.set(id, { id, cwd: p.cwd, name: '' });
      return reply({ thread: { id } });
    }
    case 'thread/name/set':
      threads.get(p.threadId).name = p.name;
      return reply({});
    case 'thread/loaded/list':
      return reply({ data: [...threads.keys()], nextCursor: null });
    case 'thread/read':
      return reply({ thread: { ...threads.get(p.threadId), status: { type: 'idle' }, preview: 'fake' } });
    case 'thread/resume':
      return reply({ thread: threads.get(p.threadId) });
    case 'thread/turns/list':
      return reply({ data: [] });
    case 'turn/start':
      reply({ turn: { id: 'pending' } });
      return setTimeout(() => turn(p.threadId, p.input[0].text), 20);
    case 'turn/interrupt':
      return reply({});
  }
  if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'unknown ' + m.method } });
});
process.stdin.on('end', () => process.exit(0));
