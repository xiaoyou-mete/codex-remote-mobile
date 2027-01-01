import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { CodexBridge } from '../plugins/codex-lan-companion/lib/bridge.mjs';
import { MobileGateway, parseMediaRange } from '../plugins/codex-lan-companion/lib/gateway.mjs';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const base = (gateway) => 'http://127.0.0.1:' + gateway.port;

function frontendHelpers() {
  const source = readFileSync(new URL('../plugins/codex-lan-companion/public/app.js', import.meta.url), 'utf8');
  const start = source.indexOf('const VIDEO_FILE_RE =');
  const end = source.indexOf('function createVideoLink(', start);
  assert.ok(start >= 0 && end > start);
  return runInNewContext(
    `${source.slice(start, end)}
     ({ decodeMediaUrl, isVideoReference, videoFileName })`,
    {
      URL,
      basename: (value) => String(value).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '',
    },
  );
}

test('phone markdown recognizes local and remote video references without mistaking images or ordinary files', () => {
  const helpers = frontendHelpers();
  const actual = '/Users/apple/dev/code/me/sqnu/晴日漫游-三维动画工程/成片/晴日漫游-86秒沿湖版-第一餐厅至文秀山.mp4';
  assert.equal(helpers.isVideoReference(actual, '/api/media/registered-video'), true);
  assert.equal(helpers.isVideoReference(actual, null), false, 'an unregistered local path must not invent a media URL');
  assert.equal(helpers.isVideoReference('/project/poster.png', '/api/media/registered-image'), false);
  assert.equal(helpers.isVideoReference('https://cdn.example.com/demo.MP4?token=1'), true);
  assert.equal(helpers.isVideoReference('http://192.168.3.42:8790/renders/result.mp4'), true);
  assert.equal(helpers.isVideoReference('//192.168.3.42/demo.webm'), true);
  assert.equal(helpers.isVideoReference('http://192.168.3.42/download?name=clip.mov'), true);
  assert.equal(helpers.isVideoReference('https://example.com/photo.jpg'), false);
  assert.equal(helpers.isVideoReference('mailto:test@example.com'), false);
  assert.equal(
    helpers.videoFileName('file:///Users/apple/My%20Video%20(1080p).mp4?download=1'),
    'My Video (1080p).mp4',
  );
});

test('byte ranges cover full, explicit, open-ended and suffix requests and reject invalid headers', () => {
  for (const [header, expected] of [
    [undefined, [0, 99, false]],
    ['bytes=5-9', [5, 9, true]],
    ['bytes=95-', [95, 99, true]],
    ['bytes=-5', [95, 99, true]],
    ['bytes=-500', [0, 99, true]],
    ['bytes=0-500', [0, 99, true]],
  ]) {
    const range = parseMediaRange(header, 100);
    assert.deepEqual([range.start, range.end, range.partial], expected);
  }
  for (const header of [
    'bytes=',
    'bytes=-',
    'bytes=-0',
    'bytes=100-',
    'bytes=8-3',
    'bytes=0-1,3-4',
    'items=0-9',
    'bytes=99999999999999999999-',
    'bytes=-99999999999999999999',
  ]) {
    assert.equal(parseMediaRange(header, 100), null, header);
  }
});

test('gateway registers conversation video links, streams byte ranges and keeps media authenticated', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'lan-video-preview-'));
  const videoPath = join(directory, '演示视频.mp4');
  const imagePath = join(directory, 'poster.png');
  const notesPath = join(directory, 'notes.txt');
  const bytes = Buffer.from(Array.from({ length: 65536 }, (_, index) => index % 251));
  const imageBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  writeFileSync(videoPath, bytes);
  writeFileSync(imagePath, imageBytes);
  writeFileSync(notesPath, 'not preview media');

  const messageText = [
    '全片已完成。',
    `- [12 秒新转场预览](${videoPath})`,
    `- [1080p 完整视频](${videoPath})`,
    `![封面](${imagePath})`,
    `[说明文档](${notesPath})`,
    '[远程视频](https://cdn.example.com/remote.mp4)',
    '```md',
    `[代码示例](${videoPath})`,
    '```',
  ].join('\n');
  const client = Object.assign(new EventEmitter(), {
    initialized: true,
    async request(method) {
      if (method === 'thread/read') {
        return { thread: { id: 'thread-video', name: '视频任务', status: { type: 'idle' }, cwd: directory } };
      }
      if (method === 'thread/turns/list') {
        return {
          data: [{
            id: 'turn-1',
            status: 'completed',
            items: [{ id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: messageText }],
          }],
        };
      }
      if (method === 'config/read') return { config: {} };
      throw new Error('unexpected app-server request: ' + method);
    },
  });
  const bridge = new CodexBridge(client);
  bridge.threads.add('thread-video');
  const gateway = new MobileGateway(bridge, { host: '127.0.0.1', port: 0 });
  await gateway.listen();
  t.after(async () => {
    await gateway.close();
    rmSync(directory, { recursive: true, force: true });
  });
  assert.match(gateway.origin, /^http:\/\//, 'plain local HTTP must not be promoted to HTTPS');

  const secret = randomBytes(32).toString('base64url');
  gateway.registerTicket(digest(secret), { threadIds: ['thread-video'], codeDigest: digest('123456') });
  const paired = await fetch(base(gateway) + '/api/pair', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: base(gateway),
      'User-Agent': 'iPhone Safari/605',
    },
    body: JSON.stringify({ ticket: secret }),
  });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie').split(';')[0];

  const snapshotResponse = await fetch(base(gateway) + '/api/threads/thread-video', {
    headers: { Cookie: cookie },
  });
  assert.equal(snapshotResponse.status, 200);
  const snapshot = await snapshotResponse.json();
  const item = snapshot.turns[0].items[0];
  assert.deepEqual(Object.keys(item.inlineMedia).sort(), [imagePath, videoPath].sort());
  const videoUrl = item.inlineMedia[videoPath];
  const imageUrl = item.inlineMedia[imagePath];
  assert.match(videoUrl, /^\/api\/media\/[A-Za-z0-9_-]{16}$/);
  assert.equal(item.inlineMedia[notesPath], undefined);
  assert.equal(item.inlineMedia['https://cdn.example.com/remote.mp4'], undefined);

  const mediaId = videoUrl.split('/').pop();
  const descriptor = await bridge.getMedia(mediaId);
  assert.equal(descriptor.video, true);
  assert.equal(descriptor.mime, 'video/mp4');
  assert.equal(descriptor.path, videoPath);
  assert.equal(descriptor.size, bytes.length);
  assert.equal(descriptor.buffer, undefined, 'videos must stream instead of being buffered');

  const imageResponse = await fetch(base(gateway) + imageUrl, { headers: { Cookie: cookie } });
  assert.equal(imageResponse.status, 200);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), imageBytes);

  assert.equal((await fetch(base(gateway) + videoUrl)).status, 401);
  assert.equal((await fetch(base(gateway) + videoUrl, { headers: { Cookie: cookie } })).status, 200);
  const full = await fetch(base(gateway) + videoUrl, { headers: { Cookie: cookie } });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('content-length'), String(bytes.length));
  assert.match(full.headers.get('content-security-policy'), /media-src 'self' http: https: blob:/);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);

  const partials = await Promise.all([
    fetch(base(gateway) + videoUrl, { headers: { Cookie: cookie, Range: 'bytes=10-29' } }),
    fetch(base(gateway) + videoUrl, { headers: { Cookie: cookie, Range: 'bytes=-7' } }),
    fetch(base(gateway) + videoUrl, { headers: { Cookie: cookie, Range: `bytes=${bytes.length - 5}-` } }),
  ]);
  assert.equal(partials[0].status, 206);
  assert.equal(partials[0].headers.get('content-range'), `bytes 10-29/${bytes.length}`);
  assert.deepEqual(Buffer.from(await partials[0].arrayBuffer()), bytes.subarray(10, 30));
  assert.equal(partials[1].status, 206);
  assert.equal(partials[1].headers.get('content-range'), `bytes ${bytes.length - 7}-${bytes.length - 1}/${bytes.length}`);
  assert.deepEqual(Buffer.from(await partials[1].arrayBuffer()), bytes.subarray(-7));
  assert.equal(partials[2].status, 206);
  assert.deepEqual(Buffer.from(await partials[2].arrayBuffer()), bytes.subarray(-5));

  const download = await fetch(base(gateway) + videoUrl + '?download=1', {
    method: 'HEAD',
    headers: { Cookie: cookie },
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-length'), String(bytes.length));
  assert.match(download.headers.get('content-disposition'), /^attachment;.*filename\*=UTF-8''/);
  assert.match(download.headers.get('content-disposition'), /%E6%BC%94%E7%A4%BA%E8%A7%86%E9%A2%91\.mp4/);

  const invalid = await fetch(base(gateway) + videoUrl, {
    headers: { Cookie: cookie, Range: `bytes=${bytes.length}-` },
  });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), `bytes */${bytes.length}`);
  assert.equal(invalid.headers.get('content-length'), '0');

  const missing = await fetch(base(gateway) + '/api/media/missing-video-id', { headers: { Cookie: cookie } });
  assert.equal(missing.status, 404);
});
