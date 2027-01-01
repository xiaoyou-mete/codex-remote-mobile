import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, afterEach } from 'node:test';
import { WebSocketServer } from 'ws';
import { AppServerClient } from '../src/app-server-client.mjs';
import {
  CodexBridge,
  buildThreadTitlePrompt,
  itemView,
  parseGeneratedThreadTitle,
} from '../src/bridge.mjs';
import { MobileGateway } from '../src/gateway.mjs';

const sockets = [];
const servers = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

function fakeServer() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  servers.push(server);
  const requests = [];
  server.on('connection', (socket) => {
    sockets.push(socket);
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      requests.push(message);
      if (message.id == null || !message.method) return;
      let result = {};
      if (message.method === 'initialize') result = { userAgent: 'fixture', codexHome: '/tmp/fixture' };
      if (message.method === 'thread/loaded/list') result = { data: ['thread-1'], nextCursor: null };
      if (message.method === 'thread/read')
        result = { thread: { id: message.params.threadId, status: { type: 'active' } } };
      if (message.method === 'thread/resume')
        result = { thread: { id: message.params.threadId, status: { type: 'active' } } };
      if (message.method === 'turn/start') result = { turn: { id: 'turn-2' } };
      socket.send(JSON.stringify({ id: message.id, result }));
    });
  });
  return new Promise((resolve) =>
    server.once('listening', () =>
      resolve({
        server,
        requests,
        endpoint: `ws://127.0.0.1:${server.address().port}`,
        send(message) {
          server.clients.values().next().value?.send(JSON.stringify(message));
        },
      }),
    ),
  );
}

test('client attaches, routes notifications, and handles one approval', async () => {
  const fixture = await fakeServer();
  const client = new AppServerClient({ endpoint: fixture.endpoint });
  const bridge = new CodexBridge(client, { threadIds: ['thread-1'] });
  await client.connect();
  await bridge.attachThread('thread-1');
  const eventPromise = new Promise((resolve) => bridge.once('event', resolve));
  fixture.send({
    method: 'item/agentMessage/delta',
    params: { threadId: 'thread-1', turnId: 'turn-1', delta: 'hello' },
  });
  assert.equal((await eventPromise).type, 'message.delta');
  fixture.send({
    id: 99,
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'item-1',
      kind: 'command',
      command: '/usr/bin/true',
      reason: 'fixture',
      availableDecisions: ['accept', 'decline'],
    },
  });
  await new Promise((resolve) => bridge.once('approval.pending', resolve));
  assert.equal(bridge.pendingApprovals('thread-1').length, 1);
  bridge.decideApproval(bridge.pendingApprovals('thread-1')[0].requestId, 'decline');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert(
    fixture.requests.some((message) => message.id === 99 && message.result?.decision === 'decline'),
  );
  await client.close();
});

test('gateway protects API and sends a message', async (t) => {
  const fixture = await fakeServer();
  const client = new AppServerClient({ endpoint: fixture.endpoint });
  const bridge = new CodexBridge(client, { threadIds: ['thread-1'] });
  await client.connect();
  const gateway = new MobileGateway(bridge, { token: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' });
  t.after(() => gateway.close());
  const address = await gateway.listen();
  const base = `http://${address.host}:${address.port}`;
  const unauthorized = await fetch(`${base}/api/threads`);
  assert.equal(unauthorized.status, 401);
  const authorized = await fetch(`${base}/api/threads`, {
    headers: { Authorization: 'Bearer xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' },
  });
  assert.equal(authorized.status, 200);
  assert.deepEqual(
    (await authorized.json()).data.map((thread) => thread.id),
    ['thread-1'],
  );
  await bridge.attachThread('thread-1');
  const sent = await fetch(`${base}/api/threads/thread-1/messages`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ text: 'hello' }),
  });
  assert.equal(sent.status, 202);
  assert(fixture.requests.some((message) => message.method === 'turn/start'));
  await client.close();
});

test('getMedia falls back to embedded rollout input_image when a temp clipboard image is gone', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-rollout-media-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const missingPath = '/var/folders/tmp/codex-clipboard-missing-1234.png';
  const pngB64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const rolloutPath = join(dir, 'rollout-test.jsonl');
  writeFileSync(
    rolloutPath,
    JSON.stringify({
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: `<image name=[Image #1] path="${missingPath}">` },
          { type: 'input_image', image_url: `data:image/png;base64,${pngB64}` },
          { type: 'input_text', text: '</image>' },
        ],
      },
    }) + '\n',
  );
  const client = Object.assign(new (await import('node:events')).EventEmitter(), {
    initialized: true,
    hostSubscription: true,
    watch() {},
    unwatch() {},
    async request(method) {
      if (method === 'thread/loaded/list') return { data: ['t-img'], nextCursor: null };
      if (method === 'thread/read')
        return { thread: { id: 't-img', status: { type: 'idle' }, path: rolloutPath } };
      if (method === 'thread/turns/list')
        return {
          data: [
            {
              id: 'turn-1',
              status: 'completed',
              items: [
                {
                  id: 'u-1',
                  type: 'userMessage',
                  content: [{ type: 'localImage', path: missingPath }],
                },
              ],
            },
          ],
        };
      return {};
    },
  });
  const bridge = new CodexBridge(client, { threadIds: ['t-img'] });
  await bridge.attachThread('t-img');
  const snap = await bridge.snapshot('t-img');
  const att = snap.turns[0].items[0].attachments[0];
  assert.match(att.url, /^\/api\/media\//);
  const mediaId = att.url.split('/').at(-1);
  const media = await bridge.getMedia(mediaId);
  assert.ok(media, 'missing temp file must be recovered from rollout input_image');
  assert.equal(media.mime, 'image/png');
  assert.equal(media.buffer.toString('base64'), pngB64);
});

test('itemView registers inline markdown images emitted inside agentMessage', () => {
  const registered = [];
  const view = (
    itemView(
      {
        id: 'msg-1',
        type: 'agentMessage',
        text: '![预览](/tmp/preview.jpg)\n\n[**视频**](/tmp/demo.mp4)',
      },
      (spec) => {
        registered.push(spec);
        return 'media-inline-1';
      },
    )
  );
  assert.equal(registered.length, 1);
  assert.equal(registered[0].path, '/tmp/preview.jpg');
  assert.deepEqual(view.inlineMedia, { '/tmp/preview.jpg': '/api/media/media-inline-1' });
});

test('buildThreadTitlePrompt and parseGeneratedThreadTitle normalize and bound Unicode safely', () => {
  assert.equal(buildThreadTitlePrompt('   '), '');
  const longCjk = '手机端发起的消息没有下面的小字排查原因'.repeat(40);
  const prompt = buildThreadTitlePrompt(longCjk);
  assert(Buffer.byteLength(prompt, 'utf8') <= 960);
  assert(!prompt.includes('\uFFFD'));

  assert.equal(parseGeneratedThreadTitle('{"title":"排查手机端副标题缺失"}'), '排查手机端副标题缺失');
  assert.equal(
    parseGeneratedThreadTitle('```json\n{"title": "  “Fix mobile subtitle。”  "}\n```'),
    'Fix mobile subtitle',
  );
  assert.equal(parseGeneratedThreadTitle('{"title":"' + '字'.repeat(50) + '"}'), '字'.repeat(36));
  assert.equal(parseGeneratedThreadTitle('not json'), null);
  assert.equal(parseGeneratedThreadTitle('{"title":"   "}'), null);
});

test('createThread + first sendMessage auto-generates title via ephemeral thread without overwriting manual names', async () => {
  const { EventEmitter } = await import('node:events');
  const calls = [];
  const watched = new Set();
  const threads = new Map();
  let nextId = 0;

  const client = Object.assign(new EventEmitter(), {
    initialized: true,
    hostSubscription: true,
    watch(id) {
      watched.add(id);
    },
    unwatch(id) {
      watched.delete(id);
    },
    async request(method, params = {}) {
      calls.push({ method, params });
      if (method === 'config/read') {
        return { config: { model: 'gpt-5', mcp_servers: { codex_app: { command: 'x' } } } };
      }
      if (method === 'thread/start') {
        const id = `t-${++nextId}`;
        const rec = { id, name: null, preview: '', ephemeral: !!params.ephemeral, status: { type: 'idle' } };
        threads.set(id, rec);
        return { thread: { ...rec }, cwd: params.cwd || '/tmp', model: params.model || 'gpt-5' };
      }
      if (method === 'turn/start') {
        const rec = threads.get(params.threadId);
        const turnId = `turn-${++nextId}`;
        if (!rec.ephemeral && !rec.preview) {
          rec.preview = params.input?.[0]?.text || '';
        }
        if (rec.ephemeral) {
          queueMicrotask(() => {
            client.emit('notification', {
              method: 'item/completed',
              params: {
                threadId: params.threadId,
                turnId,
                item: { id: 'msg-title', type: 'agentMessage', text: '{"title":"排查手机端副标题缺失。"}' },
              },
            });
            client.emit('notification', {
              method: 'turn/completed',
              params: { threadId: params.threadId, turn: { id: turnId, status: 'completed' } },
            });
          });
        }
        return { turn: { id: turnId } };
      }
      if (method === 'thread/read') {
        return { thread: { ...threads.get(params.threadId) } };
      }
      if (method === 'thread/name/set') {
        const rec = threads.get(params.threadId);
        if (rec) rec.name = params.name;
        return {};
      }
      if (method === 'thread/unsubscribe' || method === 'turn/interrupt') {
        return {};
      }
      return {};
    },
  });

  const bridge = new CodexBridge(client, { threadIds: [], autoTitleTimeoutMs: 2000 });
  const nameEventPromise = new Promise((resolve) => bridge.once('thread.name', resolve));

  const { thread } = await bridge.createThread({});
  assert.equal(thread.name, null);
  await bridge.sendMessage(thread.id, '手机端发起的消息，没有下面的小字，排查一下原因');

  const nameEvent = await nameEventPromise;
  assert.deepEqual(
    { threadId: nameEvent.threadId, name: nameEvent.name },
    { threadId: thread.id, name: '排查手机端副标题缺失' },
  );
  assert.equal(threads.get(thread.id).name, '排查手机端副标题缺失');

  const tempStart = calls.find((c) => c.method === 'thread/start' && c.params.ephemeral === true);
  assert.ok(tempStart, 'should start an ephemeral thread for title generation');
  assert.equal(tempStart.params.approvalPolicy, 'never');
  assert.equal(tempStart.params.sandbox, 'read-only');
  assert.equal(tempStart.params.threadSource, 'thread_title');
  assert.deepEqual(tempStart.params.config?.mcp_servers, { codex_app: { enabled: false } });
  const tempId = [...threads.values()].find((t) => t.ephemeral).id;
  assert.equal(watched.has(tempId), false, 'temporary title thread should be unwatched after completion');
  assert.ok(
    calls.some((c) => c.method === 'thread/unsubscribe' && c.params.threadId === tempId),
    'temporary title thread should be unsubscribed',
  );

  // Subsequent messages on the same thread do not re-trigger auto-title.
  const startsBefore = calls.filter((c) => c.method === 'thread/start' && c.params.ephemeral).length;
  await bridge.sendMessage(thread.id, '补充一条追问');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    calls.filter((c) => c.method === 'thread/start' && c.params.ephemeral).length,
    startsBefore,
  );

  // Explicitly titled threads never trigger auto-title.
  const titled = await bridge.createThread({ title: '手动标题' });
  await bridge.sendMessage(titled.thread.id, '你好');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    calls.filter((c) => c.method === 'thread/start' && c.params.ephemeral).length,
    startsBefore,
  );
});

test('auto-title aborts and does not overwrite when thread/name/updated arrives first', async () => {
  const { EventEmitter } = await import('node:events');
  const calls = [];
  const threads = new Map();
  let nextId = 0;

  const client = Object.assign(new EventEmitter(), {
    initialized: true,
    hostSubscription: true,
    watch() {},
    unwatch() {},
    async request(method, params = {}) {
      calls.push({ method, params });
      if (method === 'config/read') return { config: {} };
      if (method === 'thread/start') {
        const id = `t-${++nextId}`;
        const rec = { id, name: null, preview: '', ephemeral: !!params.ephemeral, status: { type: 'idle' } };
        threads.set(id, rec);
        return { thread: { ...rec } };
      }
      if (method === 'turn/start') {
        const turnId = `turn-${++nextId}`;
        const rec = threads.get(params.threadId);
        if (rec?.ephemeral) {
          // Simulate a manual rename arriving before the title turn finishes.
          setTimeout(() => {
            client.emit('notification', {
              method: 'thread/name/updated',
              params: { threadId: 't-1', threadName: '用户手动重命名' },
            });
          }, 5);
        }
        return { turn: { id: turnId } };
      }
      if (method === 'thread/read') return { thread: { ...threads.get(params.threadId) } };
      return {};
    },
  });

  const bridge = new CodexBridge(client, { threadIds: [], autoTitleTimeoutMs: 2000 });
  const { thread } = await bridge.createThread({});
  const renameEvent = new Promise((resolve) => bridge.once('thread.name', resolve));
  await bridge.sendMessage(thread.id, '帮我排查一个问题');
  const ev = await renameEvent;
  assert.equal(ev.name, '用户手动重命名');
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(
    calls.some((c) => c.method === 'thread/name/set'),
    false,
    'auto-title must not overwrite a manual rename',
  );
  assert.ok(
    calls.some((c) => c.method === 'turn/interrupt'),
    'aborted auto-title should interrupt the temporary turn',
  );
});
