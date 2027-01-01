import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { setImmediate as tick } from 'node:timers/promises';
import { StdioClient } from '../src/stdio-client.mjs';
import { CodexBridge } from '../src/bridge.mjs';

const line = (m) => JSON.stringify(m) + '\n';
const approve = {
  id: 0,
  method: 'item/commandExecution/requestApproval',
  params: {
    threadId: 'a',
    turnId: 't',
    itemId: 'i',
    kind: 'command',
    command: 'true',
    cwd: '/tmp',
    availableDecisions: ['accept', 'cancel'],
  },
};
async function fixture(t) {
  const desktopInput = new PassThrough(),
    desktopOutput = new PassThrough();
  const serverInput = new PassThrough(),
    serverOutput = new PassThrough();
  const ui = [],
    server = [];
  desktopOutput.on('data', (x) => ui.push(x.toString()));
  serverInput.on('data', (x) => server.push(x.toString()));
  const client = new StdioClient({ desktopInput, desktopOutput, serverInput, serverOutput });
  const host = (m) => desktopInput.write(line(m)),
    send = (m) => serverOutput.write(line(m));
  t.after(async () => {
    desktopInput.end();
    serverOutput.end();
    await client.forwarding;
  });
  const ready = once(client, 'ready');
  host({ id: 0, method: 'initialize', params: {} });
  await tick();
  send({ id: 0, result: {} });
  host({ method: 'initialized' });
  await ready;
  await tick();
  assert.equal(server.length, 2);
  assert.equal(ui.length, 1);
  ui.length = server.length = 0;
  return { client, desktopInput, serverOutput, ui, server, host, send };
}

test('stdio preserves fragmented UTF-8, opaque host traffic and response routing', async (t) => {
  const { client, serverOutput, ui, server, host, send } = await fixture(t);
  client.watch('a');
  const updates = [];
  client.on('notification', (m) => updates.push(m));
  const frame =
    '  ' +
    JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 'a', delta: '中文😀' } }) +
    '\r\n';
  for (const byte of Buffer.from(frame)) serverOutput.write(Buffer.of(byte));
  const account = { id: 14, method: 'other/request', params: { threadId: 'other' } };
  send(account);
  serverOutput.write('opaque\r\n');
  await tick();
  assert.equal(ui.join(''), frame + line(account) + 'opaque\r\n');
  assert.deepEqual(updates, [JSON.parse(frame)]);
  host({ id: 1, method: 'thread/list' });
  const call = client.request('thread/read', { threadId: 'a' });
  await tick();
  const own = server.map((s) => JSON.parse(s)).find((m) => m.method === 'thread/read');
  const reply = { id: 1, result: { host: true } };
  send({ id: own.id, result: { bridge: true } });
  send(reply);
  assert.deepEqual(await call, { bridge: true });
  await tick();
  assert.equal(ui.at(-1), line(reply));
  assert.equal(ui.length, 4);
  const timeout = client.request('thread/read', {}, 5);
  await assert.rejects(timeout, /TIMEOUT/);
  send({ id: JSON.parse(server.at(-1)).id, result: { late: true } });
  await tick();
  assert.equal(ui.length, 4);
});

test('host first invalidates mobile action immediately without a second subscribe', async (t) => {
  const { client, server, send, host, ui } = await fixture(t);
  const bridge = new CodexBridge(client, { threadIds: ['a'] });
  const attach = bridge.attachThread('a');
  await tick();
  send({ id: JSON.parse(server[0]).id, result: { data: ['a'] } });
  await tick();
  send(approve);
  send({ id: JSON.parse(server[1]).id, result: { thread: { id: 'a', status: { type: 'active' } } } });
  await attach;
  assert.deepEqual(
    server.map((s) => JSON.parse(s).method),
    ['thread/loaded/list', 'thread/read'],
  );
  assert.deepEqual(ui, [line(approve)]);
  const [card] = bridge.pendingApprovals('a');
  assert(card);
  const reply = { id: 0, result: { decision: 'cancel' } };
  host(reply);
  await tick();
  assert.deepEqual(bridge.pendingApprovals('a'), []);
  assert.throws(() => bridge.decideApproval(card.requestId, 'accept'), { status: 409 });
  assert.equal(server.at(-1), line(reply));
  assert.equal(server.length, 3);
  send({ ...approve, id: '0' });
  await tick();
  const [next] = bridge.pendingApprovals('a');
  bridge.decideApproval(next.requestId, 'cancel');
  assert.equal(server.at(-1), line({ ...reply, id: '0' }));
  assert.throws(() => bridge.decideApproval(next.requestId, 'accept'), { status: 409 });
});

test('observer error revokes grants and leaves host frames intact', async (t) => {
  const { client, send, ui, server, host } = await fixture(t);
  client.watch('a');
  client.on('serverRequest', () => {
    throw Error('test observer failure');
  });
  const pending = client.request('thread/read');
  send(approve);
  await assert.rejects(pending, /DISCONNECTED/);
  assert(!client.initialized);
  assert.throws(() => client.respond(0, { decision: 'accept' }), { status: 409 });
  const reply = { id: 0, result: { decision: 'cancel' } };
  host(reply);
  send({ method: 'afterFailure' });
  await tick();
  assert.deepEqual(ui, [line(approve), line({ method: 'afterFailure' })]);
  assert.equal(server.at(-1), line(reply));
});
