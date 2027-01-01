// A stand-in for `codex app-server`. It speaks line-delimited JSON-RPC on
// stdio and only knows the handful of methods the companion uses.
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const threads = new Map();
const approvals = new Map();
const activeTurns = new Map();
const queuedByThread = new Map();
const configState = {
  model: 'deepseek/deepseek-flash',
  model_reasoning_effort: 'high',
  approval_policy: 'on-request',
  sandbox_mode: 'workspace-write',
};
let turnSeq = 0;
let queueSeq = 0;
let approvalSeq = 0;
const logPath = process.env.FAKE_APP_LOG;
const debug = (...args) => { if (logPath) appendFileSync(logPath, args.join(' ') + '\n'); };
const send = (message) => { debug('send', JSON.stringify(message)); process.stdout.write(JSON.stringify(message) + '\n'); };
const preloadCwd = process.env.FAKE_PRELOAD_CWD || process.cwd();
if (process.env.FAKE_PRELOAD_DESKTOP === '1') {
  threads.set('desktop-1', {
    id: 'desktop-1',
    cwd: preloadCwd,
    name: '桌面会话',
    preview: '来自桌面的会话',
    ephemeral: false,
  });
}
if (process.env.FAKE_PRELOAD_EPHEMERAL === '1') {
  threads.set('ephemeral-1', {
    id: 'ephemeral-1',
    cwd: preloadCwd,
    name: null,
    preview: '',
    ephemeral: true,
  });
}

function drainQueue(threadId) {
  if (activeTurns.has(threadId)) return;
  const list = queuedByThread.get(threadId);
  if (!list?.length) return;
  const nextText = list.shift();
  setTimeout(() => turn(threadId, nextText), 20);
}

function turn(threadId, text, inputItems = null) {
  const turnId = 'turn-' + ++turnSeq;
  const itemId = 'item-' + turnId;
  activeTurns.set(threadId, { turnId, itemId });
  const content =
    Array.isArray(inputItems) && inputItems.length ? inputItems : [{ type: 'text', text }];
  send({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } });
  send({
    method: 'item/completed',
    params: {
      threadId,
      turnId,
      item: { id: 'user-' + turnId, type: 'userMessage', content },
    },
  });
  send({
    method: 'item/started',
    params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', text: '' } },
  });
  if (text.includes('审批')) {
    const id = 1000 + ++approvalSeq;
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
  if (text.includes('文件')) {
    const now = Date.now();
    send({
      method: 'item/completed',
      params: {
        threadId,
        turnId,
        item: {
          id: 'reason-' + turnId,
          type: 'reasoning',
          summary: ['先检查 `README.md` 的内容，再应用更新。'],
          content: [],
          startedAtMs: now - 2000,
          completedAtMs: now,
        },
      },
    });
    send({
      method: 'item/completed',
      params: {
        threadId,
        turnId,
        item: {
          id: 'read-' + turnId,
          type: 'commandExecution',
          command: 'sed -n 1,20p README.md',
          cwd: threads.get(threadId).cwd,
          exitCode: 0,
          status: 'completed',
          durationMs: 120,
          commandActions: [{ type: 'read', command: 'sed -n 1,20p README.md', name: 'README.md', path: 'README.md' }],
          aggregatedOutput: '旧内容',
        },
      },
    });
    const fileId = 'file-' + turnId;
    const changes = [{ path: 'README.md', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-旧内容\n+新内容' }];
    send({ method: 'item/started', params: { threadId, turnId, item: { id: fileId, type: 'fileChange', changes } } });
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: fileId, type: 'fileChange', status: 'completed', changes } } });
    const richReply = [
      '## 变更总结',
      '',
      '已更新 **核心文档** [README.md](file:///workspace/README.md#L1-L2)，包含 *斜体*、~~旧项~~ 与 [参考链接](https://example.com)：',
      '',
      '- [x] 核对 **原始内容**',
      '- [x] 应用更新并生成差异',
      '',
      '| 文件 | 状态 |',
      '| --- | --- |',
      '| `README.md` | **已修改** |',
      '',
      '```js',
      'const updated = true;',
      '```',
    ].join('\n');
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: richReply } });
    send({
      method: 'item/completed',
      params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text: richReply } },
    });
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
    activeTurns.delete(threadId);
    drainQueue(threadId);
    return;
  }
  for (const delta of ['你好，', '这是', '手机收到的回复。'])
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta } });
  send({
    method: 'item/completed',
    params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text: '你好，这是手机收到的回复。' } },
  });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
  activeTurns.delete(threadId);
  drainQueue(threadId);
}

const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const m = JSON.parse(line);
  debug('recv', JSON.stringify(m));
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
        item: { id: job.itemId, type: 'commandExecution', command: '/usr/bin/true', exitCode: 0, status: 'completed', aggregatedOutput: 'command completed\nall checks passed' },
      },
    });
    send({
      method: 'turn/completed',
      params: { threadId: job.threadId, turn: { id: job.turnId, status: 'completed' } },
    });
    activeTurns.delete(job.threadId);
    drainQueue(job.threadId);
    return;
  }
  const reply = (result) => m.id !== undefined && send({ id: m.id, result });
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize':
      return reply({ userAgent: 'fake-app-server' });
    case 'thread/start': {
      const id = 't-' + randomUUID();
      const record = {
        id,
        cwd: p.cwd || preloadCwd,
        name: '',
        preview: '',
        status: { type: 'idle' },
        ephemeral: !!p.ephemeral,
      };
      threads.set(id, record);
      return reply({
        thread: record,
        cwd: record.cwd,
        model: p.model || configState.model,
        approvalPolicy: p.approvalPolicy || configState.approval_policy,
        sandbox: p.sandbox || configState.sandbox_mode,
      });
    }
    case 'thread/name/set':
      threads.get(p.threadId).name = p.name;
      return reply({});
    case 'thread/loaded/list':
      return reply({ data: [...threads.keys()], nextCursor: null });
    case 'thread/read': {
      const t = threads.get(p.threadId);
      return reply({ thread: { ...t, status: { type: 'idle' }, preview: t?.preview || 'fake' } });
    }
    case 'thread/resume':
      return reply({ thread: threads.get(p.threadId) });
    case 'thread/turns/list': {
      const thread = threads.get(p.threadId);
      if (thread?.ephemeral) {
        if (m.id !== undefined)
          send({ id: m.id, error: { code: -32600, message: 'ephemeral threads do not support thread/turns/list' } });
        return;
      }
      return reply({ data: [] });
    }
    case 'mcpServerStatus/list':
      return reply({
        data: [
          {
            name: 'codex_app',
            runtimeStatus: 'connected',
            tools: { read_thread: { name: 'read_thread' } },
          },
        ],
      });
    case 'model/list':
      return reply({
        data: [
          {
            id: 'deepseek/deepseek-flash',
            model: 'deepseek/deepseek-flash',
            displayName: 'DeepSeek V4.1 Flash · DeepSeek',
            description: '快速日常编码模型',
            hidden: false,
            isDefault: true,
            defaultReasoningEffort: 'high',
            supportedReasoningEfforts: [
              { reasoningEffort: 'low', description: '低' },
              { reasoningEffort: 'medium', description: '中' },
              { reasoningEffort: 'high', description: '高' },
            ],
            inputModalities: ['text', 'image'],
          },
          {
            id: 'codex/gpt-6.3-astra',
            model: 'codex/gpt-6.3-astra',
            displayName: 'GPT-6.3 Astra · ChatGPT',
            description: '高阶复杂任务模型',
            hidden: false,
            isDefault: false,
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: [
              { reasoningEffort: 'low', description: '低' },
              { reasoningEffort: 'medium', description: '中' },
              { reasoningEffort: 'high', description: '高' },
              { reasoningEffort: 'max', description: '最大' },
            ],
            inputModalities: ['text', 'image'],
          },
        ],
      });
    case 'config/read':
      return reply({ config: { ...configState } });
    case 'config/batchWrite':
      for (const edit of p.edits || []) {
        if (edit?.keyPath && Object.prototype.hasOwnProperty.call(configState, edit.keyPath)) {
          configState[edit.keyPath] = edit.value;
        }
      }
      return reply({ ok: true });
    case 'turn/start': {
      const textItem = (p.input || []).find((i) => i.type === 'text');
      const rec = threads.get(p.threadId);
      if (rec && !rec.preview && textItem?.text) rec.preview = textItem.text.slice(0, 160);
      reply({ turn: { id: 'pending' } });
      return setTimeout(() => turn(p.threadId, textItem?.text || '', p.input), 20);
    }
    case 'turn/steer': {
      const active = activeTurns.get(p.threadId);
      const turnId = active?.turnId || p.expectedTurnId || 'steered';
      reply({ turnId });
      if (active) {
        const text = p.input?.[0]?.text || '引导任务';
        setTimeout(
          () =>
            send({
              method: 'item/agentMessage/delta',
              params: { threadId: p.threadId, turnId: active.turnId, itemId: active.itemId, delta: '（引导：' + text + '）' },
            }),
          10,
        );
      }
      return;
    }
    case 'thread/queue/add': {
      const text = p.input?.[0]?.text || '排队任务';
      reply({ queuedSubmission: { id: 'queued-' + ++queueSeq } });
      if (activeTurns.has(p.threadId)) {
        const list = queuedByThread.get(p.threadId) ?? [];
        list.push(text);
        queuedByThread.set(p.threadId, list);
      } else {
        setTimeout(() => turn(p.threadId, text), 20);
      }
      return;
    }
    case 'turn/interrupt':
      return reply({});
  }
  if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'unknown ' + m.method } });
});
process.stdin.on('end', () => process.exit(0));
