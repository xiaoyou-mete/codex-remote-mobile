import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { demo } from '../src/demo.mjs';
import { DesktopSession } from '../src/desktop-session.mjs';
import { AppServerClient } from '../src/app-server-client.mjs';
import { CodexBridge } from '../src/bridge.mjs';
import { MobileGateway } from '../src/gateway.mjs';

test(
  'explicit Unix API warms up without sharing, pairs only after selection and revokes on exit',
  { timeout: 30000 },
  async (t) => {
    const lab = await demo();
    const reports = [];
    const desktop = new DesktopSession({
      socket: lab.dir + '/api.sock',
      report: (message) => reports.push(message),
    });
    t.after(async () => {
      await desktop.revoke();
      await lab.close();
    });
    desktop.observe([123]);
    await desktop.prepare();
    const client = desktop.prepared;
    assert(client?.initialized);
    assert(!desktop.gateway);
    assert.deepEqual(reports, [{ state: 'standby' }]);
    await desktop.share(lab.threadId);
    assert.equal(desktop.client, client);
    const grant = reports.at(-1);
    assert(grant.state === 'ready' && grant.link && !grant.readOnly);
    desktop.observe([]);
    await desktop.ending;
    assert(!client.initialized && !desktop.gateway && !desktop.client);
    const result = await lab.owner.request('thread/read', {
      threadId: lab.threadId,
      includeTurns: false,
    });
    assert(result.thread.status.activeFlags.includes('waitingOnApproval'));
  },
);

test(
  'real Codex Unix server → authenticated HTTP/SSE → replay, cancel, command outcome, follow-up',
  { timeout: 40000 },
  async (t) => {
    const lab = await demo();
    const client = new AppServerClient({ endpoint: lab.endpoint });
    const bridge = new CodexBridge(client, { threadIds: [lab.threadId] });
    const gateway = new MobileGateway(bridge);
    const abort = new AbortController();
    t.after(async () => {
      abort.abort();
      await gateway.close();
      await client.close();
      await lab.close();
    });
    await client.connect();
    const { origin } = await gateway.listen();
    const path = '/api/threads/' + lab.threadId;
    let cookie;
    const call = (route, data) =>
      fetch(origin + route, {
        method: data ? 'POST' : 'GET',
        headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
        body: JSON.stringify(data),
      });
    const ticket = new URL(gateway.pairingLink()).hash.split('=')[1];
    const paired = await call('/api/pair', { ticket });
    assert.equal(paired.status, 200);
    cookie = paired.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('/api/pair', { ticket })).status, 401);
    assert.equal((await call(path + '/attach', {})).status, 200);
    const res = await fetch(origin + '/api/events?threadId=' + lab.threadId, {
      headers: { cookie },
      signal: abort.signal,
    });
    assert.equal(res.status, 200);
    const events = [];
    const pump = (async () => {
      let buf = '';
      for await (const text of res.body.pipeThrough(new TextDecoderStream())) {
        buf += text;
        const frames = buf.split('\n\n');
        buf = frames.pop();
        for (const frame of frames) {
          const data = frame.split('\n').find((l) => l.startsWith('data: '));
          if (data) events.push(JSON.parse(data.slice(6)));
        }
      }
    })().catch((e) => {
      if (!abort.signal.aborted) throw e;
    });
    const until = async (check) => {
      for (let i = 0; i < 250; i++) {
        if (check()) return;
        await delay(25);
      }
      assert.fail('SSE timeout: ' + events.map((e) => e.type));
    };
    const snapshot = await (await call(path)).json();
    assert.equal(snapshot.thread.id, lab.threadId);
    const [approval] = (await (await call(path + '/approvals')).json()).data;
    assert.equal(approval.command, lab.pending.params.command);
    assert.notEqual(approval.requestId, String(lab.pending.id));
    assert.ok(approval.decisions.includes('cancel'));
    const url = '/api/approvals/' + approval.requestId;
    assert.equal((await call(url, { decision: 'acceptForSession' })).status, 400);
    const ownerEvents = [];
    lab.owner.on('notification', (m) => ownerEvents.push(m));
    const results = await Promise.all([
      call(url, { decision: 'cancel' }),
      call(url, { decision: 'cancel' }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [202, 409]);
    await until(() => events.some((e) => e.type === 'turn.completed'));
    assert(events.some((e) => e.type === 'turn.completed' && e.status === 'interrupted'));
    assert(
      events.some((e) => e.type === 'approval.resolved' && e.requestId === approval.requestId),
    );
    assert(events.some((e) => e.type === 'item.completed' && e.item.status === 'declined'));
    assert(
      ownerEvents.some(
        (m) => m.method === 'serverRequest/resolved' && m.params.requestId === lab.pending.id,
      ),
    );
    assert(
      ownerEvents.some(
        (m) =>
          m.method === 'item/completed' &&
          m.params.item.id === lab.pending.params.itemId &&
          m.params.item.status === 'declined',
      ),
    );
    assert.equal((await call(path + '/messages', { text: '再测一次' })).status, 202);
    await until(() => events.some((e) => e.type === 'message.delta'));
    assert.equal(events.filter((e) => e.type === 'turn.completed').length, 1);
    await until(() => events.filter((e) => e.type === 'turn.completed').length === 2);
    assert(
      events
        .filter((e) => e.type === 'message.delta')
        .map((e) => e.text)
        .join('')
        .includes('消息'),
    );
    const before = events.length;
    const again = once(lab.owner, 'serverRequest', { signal: AbortSignal.timeout(10000) });
    lab.repeat();
    assert.equal((await call(path + '/messages', { text: '桌面先处理' })).status, 202);
    const [second] = await again;
    await until(() => events.slice(before).some((e) => e.type === 'approval.pending'));
    const pending = events.slice(before).find((e) => e.type === 'approval.pending');
    lab.owner.respond(second.id, { decision: 'cancel' });
    await until(() => events.slice(before).some((e) => e.type === 'approval.resolved'));
    assert.equal(
      (await call('/api/approvals/' + pending.requestId, { decision: 'accept' })).status,
      409,
    );
    await until(() => events.filter((e) => e.type === 'turn.completed').length === 3);

    // Only the isolated fixture's exact no-op command may be accepted here.
    const next = once(lab.owner, 'serverRequest', { signal: AbortSignal.timeout(10000) });
    lab.repeat();
    assert.equal((await call(path + '/messages', { text: '单次允许测试' })).status, 202);
    const [third] = await next;
    await until(() => events.filter((e) => e.type === 'approval.pending').length === 2);
    const last = events.findLast((e) => e.type === 'approval.pending');
    assert.equal(last.itemId, third.params.itemId);
    assert.equal(last.command, third.params.command);
    assert.match(last.command, /^(?:\/bin\/(?:zsh|bash) -lc )?\/usr\/bin\/true$/);
    assert.equal(last.threadId, lab.threadId);
    assert(last.decisions.includes('accept'));
    assert.equal(
      (await call('/api/approvals/' + last.requestId, { decision: 'accept' })).status,
      202,
    );
    await until(() => events.filter((e) => e.type === 'turn.completed').length === 4);
    assert(events.some((e) => e.type === 'approval.resolved' && e.requestId === last.requestId));
    assert(
      events.some(
        (e) => e.type === 'item.completed' && e.item.id === last.itemId && e.item.exitCode === 0,
      ),
    );
    assert(
      ownerEvents.some(
        (m) =>
          m.method === 'item/completed' &&
          m.params.item.id === last.itemId &&
          m.params.item.exitCode === 0,
      ),
    );
    abort.abort();
    await pump;
  },
);
