import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { MobileGateway, accountView, parseDesktopShowContextWindowUsage } from '../src/gateway.mjs';
import { CodexBridge } from '../src/bridge.mjs';

const request = (id = 0, threadId = 'a', params = {}) => ({
  id,
  method: 'item/commandExecution/requestApproval',
  params: {
    threadId,
    turnId: 't',
    itemId: 'i',
    cwd: '/test',
    command: 'true',
    kind: 'command',
    availableDecisions: ['accept', 'cancel', { acceptWithExecpolicyAmendment: {} }],
    ...params,
  },
});
function fixture() {
  const client = Object.assign(new EventEmitter(), {
    initialized: true,
    answered: [],
    calls: [],
    request: async function (method, p) {
      this.calls.push(method);
      if (method === 'thread/loaded/list')
        return p.cursor ? { data: ['a'] } : { data: ['unshared'], nextCursor: 'page2' };
      if (method === 'thread/resume') this.emit('serverRequest', request());
      return {
        thread: { id: p.threadId, status: { type: 'active' }, path: 'private-path', preview: 'task' },
      };
    },
    respond(id, body) {
      this.answered.push({ id, ...body });
    },
  });
  const bridge = new CodexBridge(client, { threadIds: ['a'] });
  const events = [];
  bridge.on('event', (e) => events.push(e));
  return { client, bridge, events };
}

test('authorization, pagination, early replay, opaque ids and disconnect', async () => {
  const { bridge, client, events } = fixture();
  await assert.rejects(bridge.attachThread('unshared'), { code: 'THREAD_NOT_LOADED' });
  client.emit('notification', { method: 'account/updated', params: { email: 'private' } });
  client.emit('serverRequest', request(11, 'unshared'));
  assert.equal(events.length, 0);
  await Promise.all([bridge.attachThread('a'), bridge.attachThread('a')]);
  assert.equal(client.calls.filter((m) => m === 'thread/resume').length, 1);
  const [card] = bridge.pendingApprovals('a');
  assert.deepEqual(card.decisions, ['cancel', 'accept']);
  assert.throws(() => bridge.decideApproval('0', 'accept'), { status: 409 });
  assert.throws(() => bridge.decideApproval(card.requestId, 'decline'), { status: 400 });
  bridge.decideApproval(card.requestId, 'accept');
  assert.deepEqual(client.answered, [{ id: 0, decision: 'accept' }]);
  assert.throws(() => bridge.decideApproval(card.requestId, 'accept'), { status: 409 });
  client.emit('notification', {
    method: 'serverRequest/resolved',
    params: { threadId: 'unshared', requestId: 0 },
  });
  assert.equal(bridge.pendingApprovals('a').length, 1);
  client.emit('notification', {
    method: 'serverRequest/resolved',
    params: { threadId: 'a', requestId: 0 },
  });
  assert.equal(events.at(-1).type, 'approval.resolved');
  client.emit('serverRequest', request(12));
  const [other] = bridge.pendingApprovals('a');
  client.emit('disconnected');
  assert.throws(() => bridge.decideApproval(other.requestId, 'accept'), { status: 409 });
  await assert.rejects(bridge.sendMessage('a', 'hi'), { code: 'NOT_ATTACHED' });
  assert.equal(client.answered.length, 1);
});

test('delegates special requests to desktop, removes stale cards and protects internal data', async () => {
  const { bridge, client, events } = fixture();
  await bridge.attachThread('a');
  client.emit('serverRequest', request(1, 'a', { kind: 'humanCommand' }));
  client.emit('serverRequest', request(2, 'a', { additionalPermissions: { fileSystem: {} } }));
  client.emit('serverRequest', { ...request(3), method: 'item/permissions/requestApproval' });
  client.emit('serverRequest', { ...request(4), method: 'item/tool/requestUserInput' });
  client.emit('serverRequest', { ...request(5), method: 'item/fileChange/requestApproval' });
  for (const a of bridge.pendingApprovals('a').slice(1)) {
    assert(!a.decisions.includes('accept'));
    assert.throws(() => bridge.decideApproval(a.requestId, 'accept'));
  }
  for (const threadId of ['a', 'unshared'])
    client.emit('notification', {
      method: 'item/started',
      params: {
        threadId,
        item: {
          id: 'k',
          type: 'mcpToolCall',
          tool: 'name',
          arguments: { key: 'sensitive' },
          result: 'sensitive',
        },
      },
    });
  assert(!JSON.stringify(events).includes('sensitive'));
  assert.equal(events.filter((e) => e.type === 'item.started').length, 1);
  client.emit('notification', {
    method: 'turn/completed',
    params: { threadId: 'a', turn: { id: 't', status: 'failed' } },
  });
  assert.equal(bridge.pendingApprovals('a').length, 0);
  assert.equal(client.answered.length, 0);
});

test('one-use pairing, device replacement, same-origin writes and thread-specific SSE', async (t) => {
  const { bridge, client } = fixture();
  const g = new MobileGateway(bridge);
  const { origin } = await g.listen();
  t.after(() => g.close());
  const post = (route, obj, cookie = '', site = origin) =>
    fetch(origin + route, {
      method: 'POST',
      headers: { cookie, origin: site, 'content-type': 'application/json' },
      body: JSON.stringify(obj),
    });
  const ticket = () => new URL(g.pairingLink()).hash.split('=')[1];
  const code = ticket();
  const pair = () => post('/api/pair', { ticket: code });
  const attempts = await Promise.all([pair(), pair()]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 401]);
  const cookie = attempts.find((r) => r.ok).headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const session = cookie.split(';')[0];
  const get = (path) => fetch(origin + path, { headers: { cookie: session } });
  assert.equal((await post('/api/threads/a/attach', {}, session, 'https://other.test')).status, 403);
  assert.equal((await post('/api/threads/unshared/attach', {}, session)).status, 404);
  assert.equal((await post('/api/threads/a/attach', {}, session)).status, 200);
  assert(!(await (await get('/api/threads')).text()).includes('private-path'));
  assert.equal((await get('/api/events?threadId=unshared')).status, 409);
  assert.equal((await post('/api/rpc', { method: 'command/exec' }, session)).status, 404);
  const stream = await get('/api/events?threadId=a');
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /event: ready/);
  client.emit('notification', {
    method: 'item/agentMessage/delta',
    params: { threadId: 'unshared', delta: 'not-for-this-device' },
  });
  client.emit('notification', {
    method: 'item/agentMessage/delta',
    params: { threadId: 'a', delta: 'visible' },
  });
  const { value } = await reader.read();
  assert.match(value, /visible/);
  assert.doesNotMatch(value, /not-for-this-device/);
  await post('/api/pair', { ticket: ticket() });
  assert((await reader.read()).done);
  assert.equal((await get('/api/threads')).status, 401);
  g.ticket = { value: code, expiry: 0 };
  assert.equal((await pair()).status, 401);
});

test('plain HTTP is loopback only', () => {
  const { bridge } = fixture();
  assert.throws(() => new MobileGateway(bridge, { host: '192.168.1.2' }), /TLS/);
  assert.throws(() => new MobileGateway(bridge, { host: '0.0.0.0' }));
});

test('desktop context usage setting defaults to visible and honors an explicit false', () => {
  assert.equal(parseDesktopShowContextWindowUsage('[desktop]\nshow-context-window-usage = true\n'), true);
  assert.equal(parseDesktopShowContextWindowUsage('[desktop]\nshow-context-window-usage = false # hidden\n'), false);
  assert.equal(parseDesktopShowContextWindowUsage('[desktop]\n"show-context-window-usage" = false\n'), false);
  assert.equal(parseDesktopShowContextWindowUsage('[other]\nshow-context-window-usage = false\n'), true);
  assert.equal(parseDesktopShowContextWindowUsage('[desktop]\nautoArchiveAfterDays = 30\n'), true);
  assert.equal(parseDesktopShowContextWindowUsage('show-context-window-usage = false\n'), true);
  assert.equal(parseDesktopShowContextWindowUsage(null), true);
});

test('account quota falls back when desktop usage is empty', () => {
  const fallback = {
    planType: 'plus',
    primary: { usedPercent: 10, windowMinutes: 300, resetsAtMs: 1000 },
    secondary: { usedPercent: 2, windowMinutes: 10080, resetsAtMs: 2000 },
  };
  const view = accountView({ usage: { primary: null, secondary: null, credits: null } }, fallback);
  assert.equal(view.usage.primary.usedPercent, 10);
  assert.equal(view.usage.secondary.usedPercent, 2);
  assert.equal(view.plan.type, 'plus');
});

test('account quota prefers live account/rateLimits/read snapshot over stale fallback', () => {
  const staleFallback = {
    planType: 'plus',
    primary: { usedPercent: 60, windowMinutes: 300, resetsAtMs: 1798300511000 },
    secondary: { usedPercent: 22, windowMinutes: 10080, resetsAtMs: 1798866369000 },
  };
  const liveRateLimits = {
    ordinaryUsageAllowed: false,
    rateLimits: {
      limitId: 'codex',
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1798797372 },
      secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: 1799384172 },
      credits: { hasCredits: false, unlimited: false, balance: '0' },
      planType: 'plus',
    },
    rateLimitsByLimitId: {
      codex: {
        limitId: 'codex',
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1798797372 },
        secondary: { usedPercent: 16, windowDurationMins: 10080, resetsAt: 1799384172 },
        credits: { hasCredits: false, unlimited: false, balance: '0' },
        planType: 'plus',
      },
    },
  };
  const view = accountView({ account: null }, staleFallback, liveRateLimits);
  assert.equal(view.usage.primary.usedPercent, 100);
  assert.equal(view.usage.primary.windowMinutes, 300);
  assert.equal(view.usage.primary.resetsAtMs, 1798797372000);
  assert.equal(view.usage.secondary.usedPercent, 16);
  assert.equal(view.plan.type, 'plus');

  const noPrimaryLive = accountView(
    { account: null },
    staleFallback,
    {
      rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: null, windowDurationMins: null, resetsAt: null },
        secondary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 1799384172 },
        planType: 'pro100',
      },
    },
  );
  assert.equal(noPrimaryLive.usage.primary, null);
  assert.equal(noPrimaryLive.usage.secondary.usedPercent, 30);
});

test('default scope is empty and file approval needs the exact change in the same turn', async () => {
  const { client, bridge } = fixture();
  const empty = new CodexBridge(client);
  assert.deepEqual(await empty.listThreads(), []);
  await assert.rejects(empty.attachThread('a'), { status: 404 });
  await bridge.attachThread('a');
  const change = { path: 'a.txt', kind: { type: 'update' }, diff: '-a\n+b' };
  client.emit('notification', {
    method: 'item/started',
    params: { threadId: 'a', turnId: 't', item: { type: 'fileChange', id: 'patch', changes: [change] } },
  });
  const ask = (id, turnId, extra = {}) => {
    client.emit('serverRequest', {
      id,
      method: 'item/fileChange/requestApproval',
      params: { threadId: 'a', turnId, itemId: 'patch', ...extra },
    });
    return bridge.pendingApprovals('a').at(-1);
  };
  assert(!ask(1, 'other').decisions.includes('accept'));
  assert(!ask(2, 't', { grantRoot: '/other' }).decisions.includes('accept'));
  const card = ask(3, 't');
  assert.equal(card.changes[0].diff, change.diff);
  assert(card.decisions.includes('accept'));
  client.emit('notification', {
    method: 'thread/status/changed',
    params: { threadId: 'a', status: { type: 'idle' } },
  });
  assert.throws(() => bridge.decideApproval(card.requestId, 'accept'), { status: 409 });
  assert.equal(bridge.pendingApprovals('a').length, 0);
});
