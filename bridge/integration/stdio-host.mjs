// Test-only child of the disposable desktop. No real profile or remote endpoint.
import { connect } from 'node:net';
import { statSync, createWriteStream, createReadStream } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { StdioClient } from '../src/stdio-client.mjs';
import { CodexBridge } from '../src/bridge.mjs';
import { MobileGateway } from '../src/gateway.mjs';
import { startRelay } from '../src/isolated-relay.mjs';
import assert from 'node:assert/strict';

const root = process.env.CODEX_HOME;
if (
  !/^\/private\/tmp\/codex-lan-probe-[a-zA-Z0-9]{6}$/.test(root) ||
  statSync(root).uid !== process.getuid() ||
  (statSync(root).mode & 0o777) !== 0o700
)
  throw Error('DISPOSABLE_PROFILE_REQUIRED');
const status = connect(root + '/lab.sock');
const pid = process.send ? Number(process.argv[2]) : process.ppid;
const report = (data) => status.write(JSON.stringify({ pid, ...data }) + '\n');
status.on('error', () => {});
const input = createWriteStream(null, { fd: 3 });
const output = createReadStream(null, { fd: 4 });
const client = new StdioClient({
  desktopInput: process.stdin,
  desktopOutput: process.stdout,
  serverInput: input,
  serverOutput: output,
});
client.forwarding.catch(() => report({ failed: 'stdio' }));
output.once('close', () => {
  status.end();
  process.exit(0);
});
report({ phase: 'spawn' });
const run = async () => {
  await once(client, 'ready', { signal: AbortSignal.timeout(16000) });
  report({ phase: 'ready' });
  // The app can restart a transient server while loading its host tools.
  // No message or thread is created until the host has advertised read_thread.
  let entry;
  const deadline = Date.now() + 22000;
  for (let checks = 1; client.initialized && Date.now() < deadline; checks++) {
    await delay(checks === 1 ? 1500 : 2000);
    const mcp = await client.request('mcpServerStatus/list', {
      serverName: 'codex_app',
      detail: 'toolsAndAuthOnly',
      limit: 10,
    });
    entry = mcp.data.find((s) => s.name === 'codex_app');
    if (entry?.tools?.read_thread && !entry.toolsError) break;
    if (checks === 1) report({ phase: 'waiting-for-desktop-tools' });
  }
  const permission = createInterface({ input: status });
  report({
    phase: 'tools',
    tools: Object.keys(entry?.tools ?? {}).length,
    readThread: !!entry?.tools?.read_thread,
    listed: !!entry,
    error: !!entry?.toolsError,
  });
  if (!entry?.tools?.read_thread || entry.toolsError) return false;
  const [reply] = await once(permission, 'line', { signal: AbortSignal.timeout(9000) });
  if (reply !== 'run' && reply !== 'crash') return false;
  const started = await client.request('thread/start', {
    cwd: root,
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
    modelProvider: 'fixture',
  });
  if (started.modelProvider !== 'fixture' || started.approvalsReviewer !== 'user')
    throw Error('WRONG_FIXTURE');
  report({ phase: 'started' });
  const threadId = started.thread.id;
  const bridge = new CodexBridge(client, { threadIds: [threadId] });
  await bridge.attachThread(threadId);
  const audit = async () => {
    const { data } = await client.request('mcpServerStatus/list', {
      threadId,
      serverName: 'codex_app',
      detail: 'toolsAndAuthOnly',
    });
    const app = data.find((s) => s.name === 'codex_app');
    report({
      phase: 'thread-tools',
      tools: Object.keys(app?.tools ?? {}).length,
      readThread: !!app?.tools?.read_thread,
      listed: !!app,
      status: app?.runtimeStatus,
      error: !!app?.toolsError,
    });
    assert(app?.tools?.read_thread && !app.toolsError && app.runtimeStatus === 'connected');
    return Object.keys(app.tools).sort();
  };
  const inventory = await audit();
  const readTool = async () => {
    const result = await client.request('mcpServer/tool/call', {
      threadId,
      server: 'codex_app',
      tool: 'read_thread',
      arguments: { threadId, includeTurns: false },
    });
    const value = JSON.stringify([result.structuredContent, result.content]);
    const matched = !result.isError && value.includes(threadId);
    report({
      phase: 'desktop-read',
      matched,
      waiting: value.includes('waitingOnApproval'),
      active: value.includes('active'),
      idle: value.includes('idle'),
    });
    assert(matched);
  };
  await readTool();
  const events = [];
  bridge.on('event', (e) => events.push(e));
  const gateway = new MobileGateway(bridge);

  try {
    const input = [{ type: 'text', text: '隔离测试，仅使用本地模拟模型。', text_elements: [] }];
    const { turn } = await client.request('turn/start', { threadId, input });
    const until = async (fn) => {
      for (let i = 0; i < 300; i++) {
        if (fn()) return;
        if (events.some((e) => e.type === 'turn.completed' && e.status === 'failed')) break;
        await delay(30);
      }
      report({
        phase: 'timeout',
        seen: [...new Set(events.map((e) => e.type))],
        items: events.filter((e) => e.item).map((e) => e.item.type),
      });
      throw Error('timeout');
    };
    await until(() => bridge.pendingApprovals(threadId).length === 1);
    const [card] = bridge.pendingApprovals(threadId);
    assert.equal(card.threadId, threadId);
    assert.equal(card.turnId, turn.id);
    assert.match(card.command, /^(?:\/bin\/(?:bash|zsh|sh) -lc )?\/usr\/bin\/true$/);
    assert.equal(card.reason, '验证手机审批通道。此测试命令不修改文件，可以取消本轮。');
    assert(card.decisions.includes('cancel'));
    const state = async () =>
      (await client.request('thread/read', { threadId, includeTurns: false })).thread.status;
    const active = await state();
    assert.equal(active.type, 'active');
    assert(active.activeFlags.includes('waitingOnApproval'));
    await readTool();
    await gateway.listen();
    // Send the fresh ticket solely to the private harness, never to stdout.
    const wait = () =>
      once(permission, 'line', { signal: AbortSignal.timeout(18000) }).then(([value]) =>
        assert.equal(value, 'continue'),
      );
    report({ phase: 'browser', link: gateway.pairingLink() });
    await wait();
    await until(() => events.some((e) => e.type === 'turn.completed'));
    const resolved = events.some(
      (e) => e.type === 'approval.resolved' && e.requestId === card.requestId,
    );
    const declined = events.some(
      (e) => e.type === 'item.completed' && e.item.id === card.itemId && e.item.status === 'declined',
    );
    const interrupted = events.some(
      (e) => e.type === 'turn.completed' && e.turnId === turn.id && e.status === 'interrupted',
    );
    const after = await state();
    await readTool();
    report({ phase: 'approval', resolved, declined, interrupted, after: after.type });
    assert(resolved && declined && interrupted && after.type === 'idle');
    await wait();
    await until(() => events.filter((e) => e.type === 'turn.completed').length === 2);
    const last = events.findLast((e) => e.type === 'turn.completed');
    assert.equal(last.status, 'completed');
    const deltas = events.filter((e) => e.type === 'message.delta' && e.turnId === last.turnId);
    assert(
      deltas
        .map((e) => e.text)
        .join('')
        .includes('消息'),
    );
    report({ phase: 'sse', chunks: deltas.length, beforeCompletionMs: last.at - deltas[0].at });
    assert.deepEqual(await audit(), inventory);
    await readTool();
    if (reply === 'crash') {
      await gateway.close();
      const relay = await startRelay(client, threadId);
      const url = new URL(relay.link);
      const headers = { origin: url.origin, 'content-type': 'application/json' };
      const post = (route, data) =>
        fetch(url.origin + route, {
          method: 'POST',
          headers,
          body: JSON.stringify(data),
          signal: AbortSignal.timeout(4000),
        });
      try {
        const pair = await post('/api/pair', { ticket: url.hash.slice(6) });
        assert.equal(pair.status, 200);
        headers.cookie = pair.headers.get('set-cookie').split(';')[0];
        const start = events.length;
        const sent = await post('/api/threads/' + threadId + '/messages', {
          text: '在流式回复中测试转发器退出',
        });
        assert.equal(sent.status, 202);
        const { turnId } = await sent.json();
        const current = () => events.slice(start).filter((e) => e.turnId === turnId);
        await until(() => current().some((e) => e.type === 'message.delta'));
        assert(!current().some((e) => e.type === 'turn.completed'));
        assert(relay.worker.kill('SIGKILL'));
        const [, signal] = await relay.exit;
        assert.equal(signal, 'SIGKILL');
        const atExit = current().filter((e) => e.type === 'message.delta').length;
        assert(!current().some((e) => e.type === 'turn.completed'));
        await until(() => current().some((e) => e.type === 'turn.completed'));
        assert.equal(current().find((e) => e.type === 'turn.completed').status, 'completed');
        const more = current().filter((e) => e.type === 'message.delta').length - atExit;
        assert(more > 0);
        await assert.rejects(
          fetch(url.origin + '/api/health', { headers, signal: AbortSignal.timeout(1500) }),
        );
        assert(client.initialized);
        assert.equal((await state()).type, 'idle');
        assert.deepEqual(await audit(), inventory);
        await readTool();
        report({ phase: 'relay-killed', signal, more, portClosed: true, completed: true });
      } finally {
        relay.stop();
      }
      // Kill the primary API pipe owner only after its first text delta.
      const { turn: next } = await client.request('turn/start', { threadId, input });
      await until(() => events.some((e) => e.type === 'message.delta' && e.turnId === next.id));
      assert(!events.some((e) => e.type === 'turn.completed' && e.turnId === next.id));
      process.send({ phase: 'fault', threadId, turnId: next.id });
      return false;
    }
  } finally {
    await gateway.close();
  }
  return true;
};
run()
  .then((ok) => {
    if (ok) report({ done: true });
  })
  .catch((e) => report({ failed: e.code ?? e.name, line: e.stack?.match(/stdio-host.mjs:(\d+)/)?.[1] }));
