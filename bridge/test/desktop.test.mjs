import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopSession } from '../src/desktop-session.mjs';
import { DesktopReader, DesktopSnapshots } from '../src/desktop-reader.mjs';

test('grant belongs to one launch and is revoked even during rapid relaunch', async () => {
  const session = new DesktopSession();
  const id = '01234567-0123-4567-89ab-0123456789ab';
  await assert.rejects(session.share(id), /INVALID_SELECTION/);
  session.observe([125]);
  const pending = session.share(id);
  session.observe([126]);
  await pending;
  assert(!session.client && !session.gateway);
  let closed = 0;
  session.gateway = { close: () => closed++ };
  session.client = { close: () => closed++ };
  session.observe([126, 127]);
  assert.equal(closed, 0);
  session.observe([127]);
  assert.equal(closed, 2);
  assert(!session.gateway);
  session.observe([]);
  assert(!session.pid);
});
test('desktop snapshots omit inferred terminal status, private items and unrelated threads', async () => {
  const calls = [];
  const reader = {
    request: async (method, p) => {
      calls.push(method);
      assert.equal(p.threadId, 'scope');
      if (method === 'thread/read') return { thread: { id: 'scope', status: { type: 'notLoaded' } } };
      return {
        data: [
          { turnId: 'one', item: { id: 'a', type: 'reasoning', text: 'private' } },
          { turnId: 'one', item: { id: 'b', type: 'agentMessage', text: 'hello' } },
        ],
      };
    },
  };
  const b = new DesktopSnapshots(reader, 'scope');
  const samples = await Promise.all([b.snapshot('scope'), b.snapshot('scope')]);
  assert.equal(samples[0], samples[1]);
  assert.equal(calls.filter((m) => m === 'thread/items/list').length, 1);
  assert(!JSON.stringify(samples).match(/private|notLoaded/));
  await assert.rejects(b.snapshot('unshared'), { status: 404 });
  await assert.rejects(b.enqueue('scope', 'test'), { status: 403 });
  const c = new DesktopReader();
  for (const method of ['turn/start', 'thread/resume', 'thread/queue/add'])
    await assert.rejects(c.request(method, {}), { status: 403 });
});

test('ordinary launch warms up one reader and grants nothing until local selection', async (t) => {
  const { EventEmitter } = await import('node:events');
  const id = '01234567-0123-4567-89ab-0123456789ab';
  const signals = [];
  let connections = 0,
    reads = 0;
  const reader = Object.assign(new EventEmitter(), {
    async connect() {
      connections++;
      this.initialized = true;
    },
    async close() {
      this.initialized = false;
    },
    async request(method, params) {
      assert.equal(method, 'thread/read');
      assert.equal(params.threadId, id);
      reads++;
      return { thread: { id, preview: 'fixture' } };
    },
  });
  const s = new DesktopSession({ createReader: () => reader, report: (v) => signals.push(v.state) });
  t.after(() => s.revoke());
  s.observe([111]);
  await Promise.all([s.prepare(), s.prepare()]);
  assert.equal(connections, 1);
  assert.equal(reads, 0);
  assert(!s.gateway);
  assert.deepEqual(signals, ['standby']);
  await s.share(id);
  assert.equal(connections, 1);
  assert.equal(reads, 1);
  assert(s.gateway);
  reader.emit('disconnected');
  assert(!s.gateway);
  assert(s.retry);
  s.observe([]);
  assert(!s.retry);
  await s.ending;
});

test('closing a desktop during reader startup cannot resurrect it', async () => {
  const { EventEmitter, once } = await import('node:events');
  const r = Object.assign(new EventEmitter(), {
    connect() {
      return once(this, 'ready');
    },
    async close() {
      this.emit('ready');
    },
  });
  const states = [];
  const s = new DesktopSession({ createReader: () => r, report: (m) => states.push(m.state) });
  s.observe([123]);
  const warming = s.prepare();
  await new Promise((resolve) => setImmediate(resolve));
  s.observe([]);
  await warming;
  assert(!s.client && !s.gateway);
  assert(!states.includes('standby'));
});
