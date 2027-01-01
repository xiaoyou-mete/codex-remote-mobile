// 仅记录上游 a0a2210 的行为。风险用例通过表示复现了问题，不能作为安全验收标准。
// Node 26 下可限制为仅读取测试和上游文件，禁用网络与子进程。
// node --permission --allow-fs-read=research/companion-approval.test.mjs --allow-fs-read=codex-lan-companion/server.js research/companion-approval.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// 沿用上游 test/user-questions.test.js 的分段方法，不导入或启动 server.js。
const source = readFileSync(new URL('../codex-lan-companion/server.js', import.meta.url), 'utf8');
function section(start, end) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first);
  assert(first >= 0 && last > first, '上游结构已变，请核对 ' + start);
  return source.slice(first, last);
}
const handler = new vm.Script([
  section('function compact(', 'function messageSortCompare('),
  section('function normalizeApprovalDecision(', 'async function serveStatic('),
  'respondToApproval',
].join('\n'));

const threadId = 'fixture-thread';
function approval(id) {
  return {
    method: 'item/commandExecution/requestApproval', id,
    params: { threadId, turnId: 'fixture-turn', itemId: 'item-' + id, command: 'fixture only' },
  };
}

function fixture(messages, { writable = true, timeout = false } = {}) {
  const calls = [];
  const client = {
    events: messages.map(message => ({ message, timestamp: new Date().toISOString() })),
    async request(method, params) {
      calls.push({ method, ...params });
      if (timeout) throw new Error('simulated timeout');
      return { resultType: 'success' };
    },
  };
  const respond = handler.runInNewContext({
    ALLOW_WRITE: writable, codexIpcClient: client, getCodexIpcClient: () => client,
    findThread: async id => id === threadId ? { id } : null, recordNotice() {},
  }, { contextCodeGeneration: { strings: false, wasm: false } });
  const decline = requestId => respond({ threadId, requestId, approvalKind: 'command', decision: 'decline' });
  return { calls, decline };
}

test('命令拒绝只发给内存中的模拟客户端', async () => {
  const { calls, decline } = fixture([approval('req')]);
  assert.equal((await decline('req')).ok, true);
  assert.deepEqual(calls, [{
    method: 'thread-follower-command-approval-decision', hostId: 'local',
    conversationId: threadId, requestId: 'req', decision: 'decline',
  }]);
});

test('只读模式在调用模拟客户端之前返回 403', async () => {
  const { calls, decline } = fixture([approval('req')], { writable: false });
  await assert.rejects(decline('req'), { status: 403 });
  assert.equal(calls.length, 0);
});

// 以下是上游风险复现。修复后应改为断言冲突时零次发送，超时时仅发送一次。
test('风险复现 · 过期 ID 错投到同一对话的另一请求', async () => {
  const { calls, decline } = fixture([approval('current')]);
  await decline('expired');
  assert.deepEqual(calls.map(c => c.requestId), ['current']);
});

test('风险复现 · 页面传来的字符串 ID 未匹配原始数字 ID，错投到下一请求', async () => {
  const { calls, decline } = fixture([approval(123), approval(124)]);
  await decline('123');
  assert.deepEqual(calls.map(c => c.requestId), [124]);
});

test('风险复现 · 模拟事件流中已有解除通知仍可重复提交', async () => {
  const { calls, decline } = fixture([
    approval('done'), { method: 'serverRequest/resolved', params: { threadId, requestId: 'done' } },
  ]);
  await decline('done');
  assert.equal(calls.length, 1);
});

test('风险复现 · 请求未提供拒绝选项，处理器仍转发拒绝', async () => {
  const message = approval('limited');
  message.params.availableDecisions = ['cancel'];
  const { calls, decline } = fixture([message]);
  await decline('limited');
  assert.deepEqual(calls.map(c => c.decision), ['decline']);
});

test('风险复现 · 超时后轮换两个方法和两种拒绝值，共尝试四次', async () => {
  const { calls, decline } = fixture([approval('req')], { timeout: true });
  await assert.rejects(decline('req'), /simulated timeout/);
  assert.deepEqual(calls.map(c => c.decision), ['decline', 'deny', 'decline', 'deny']);
  assert.equal(new Set(calls.map(c => c.method)).size, 2);
});
