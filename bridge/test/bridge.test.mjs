import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, afterEach } from 'node:test';
import { WebSocketServer } from 'ws';
import { AppServerClient } from '../src/app-server-client.mjs';
import { CodexBridge, itemView } from '../src/bridge.mjs';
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
