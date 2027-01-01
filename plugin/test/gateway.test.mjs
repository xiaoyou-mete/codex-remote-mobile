import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { MobileGateway, accountView, parseDesktopShowContextWindowUsage } from '../plugins/codex-lan-companion/lib/gateway.mjs';
import { bundleQrcode } from '../scripts/build.mjs';
import { loadConfig, readTls, resolveCodex } from '../plugins/codex-lan-companion/lib/config.mjs';

const base = (gateway) => 'http://127.0.0.1:' + gateway.port;
const digestOf = (secret) => createHash('sha256').update(secret).digest('hex');
const post = (gateway, path, data, cookie) =>
  fetch(base(gateway) + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: base(gateway),
      'User-Agent': 'iPhone Safari/605',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(data),
  });
function fixture() {
  const client = Object.assign(new EventEmitter(), { initialized: true });
  const bridge = Object.assign(new EventEmitter(), {
    client,
    threads: new Set(['a', 'b']),
    sequence: 0,
    requests: new Map(),
    async listThreads() {
      return ['a', 'b'].filter((id) => this.threads.has(id)).map((id) => ({ id, name: id }));
    },
    async listModels() {
      return {
        models: [{ model: 'test-model', displayName: 'Test Model', isDefault: true, supportedReasoningEfforts: ['low', 'high'] }],
        defaultModel: 'test-model',
        defaultEffort: 'high',
      };
    },
    getMedia(id) {
      if (id === 'media-a-1234') return { threadId: 'a', mime: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) };
      if (id === 'media-b-1234') return { threadId: 'b', mime: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) };
      return null;
    },
    async sendMessage() {
      return { turnId: 'turn-1' };
    },
    async enqueue() {
      return { queued: true };
    },
    async steer(_id, expectedTurnId) {
      return { turnId: expectedTurnId };
    },
    async updateSettings(_id, patch) {
      return { model: patch.model || 'test-model', effort: patch.effort || 'high', permission: patch.permission || 'auto' };
    },
    defaultCwd: '/tmp',
    async listWorkspaces() {
      return [{ path: '/tmp', name: 'tmp' }];
    },
    async createThread(params = {}) {
      const id = 'created-' + (this.threads.size + 1);
      this.threads.add(id);
      const cwd = params.cwd === null || params.cwd === '' ? null : params.cwd || '/tmp';
      return {
        thread: { id, name: params.title || null, preview: '', status: { type: 'idle' }, ...(cwd ? { cwd } : {}) },
        settings: { model: params.model || 'test-model', effort: params.effort || 'high', permission: params.permission || 'auto' },
      };
    },
  });
  return { bridge };
}
async function open(t, options) {
  const { bridge } = fixture();
  const gateway = new MobileGateway(bridge, { host: '127.0.0.1', port: 0, ...options });
  await gateway.listen();
  t.after(() => gateway.close());
  return gateway;
}
// Register a ticket; the Mac panel normally generates the link secret and code.
function ticketFor(gateway, { threadId, code = '123456', secret = randomBytes(32).toString('base64url') } = {}) {
  gateway.registerTicket(digestOf(secret), {
    threadIds: threadId ? [threadId] : null,
    codeDigest: digestOf(code),
  });
  return { secret, code };
}
// Pair a phone by scanning the link and return its cookie.
async function pair(gateway, options = {}) {
  const { secret } = ticketFor(gateway, options);
  const granted = await post(gateway, '/api/pair', { ticket: secret });
  assert.equal(granted.status, 200);
  assert.match(granted.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  return { cookie: granted.headers.get('set-cookie').split(';')[0], secret };
}

test('scanning the link pairs the phone directly and spends the ticket', async (t) => {
  const gateway = await open(t);
  const secret = randomBytes(32).toString('base64url');
  // No ticket: nothing to redeem.
  assert.equal((await post(gateway, '/api/pair', { ticket: secret })).status, 401);
  const ticket = ticketFor(gateway, { secret, code: '654321' });
  assert.ok(ticket);
  // Before pairing the phone has no session at all.
  assert.equal((await fetch(base(gateway) + '/api/threads')).status, 401);
  const granted = await post(gateway, '/api/pair', { ticket: secret });
  assert.equal(granted.status, 200);
  assert.equal((await granted.json()).ok, true);
  const cookie = granted.headers.get('set-cookie').split(';')[0];
  const [device] = gateway.deviceList();
  assert.equal(device.name, 'iPhone · Safari');
  assert.equal(device.access, undefined, 'paired devices always have control');
  assert.equal(device.threadIds, null);
  assert.equal(device.session, undefined, 'the session secret is not part of the device record');
  // Both the link and its code are single-use.
  assert.equal((await post(gateway, '/api/pair', { ticket: secret })).status, 401);
  assert.equal((await post(gateway, '/api/pair', { code: '654321' })).status, 401);
  const threads = await fetch(base(gateway) + '/api/threads', { headers: { Cookie: cookie } });
  assert.deepEqual((await threads.json()).data, [
    { id: 'a', name: 'a' },
    { id: 'b', name: 'b' },
  ]);
  // Paired phones always have control, including sending, queueing and steering messages.
  const write = await post(gateway, '/api/threads/a/messages', { text: 'hi' }, cookie);
  assert.equal(write.status, 202);
  assert.deepEqual(await write.json(), { turnId: 'turn-1' });
  const queued = await post(gateway, '/api/threads/a/queue', { text: 'next' }, cookie);
  assert.equal(queued.status, 202);
  assert.deepEqual(await queued.json(), { queued: true });
  const steered = await post(
    gateway,
    '/api/threads/a/steer',
    { text: 'adjust', expectedTurnId: 'turn-1' },
    cookie,
  );
  assert.equal(steered.status, 202);
  assert.deepEqual(await steered.json(), { turnId: 'turn-1' });
  const settings = await post(
    gateway,
    '/api/threads/a/settings',
    { model: 'test-model', effort: 'high', permission: 'auto' },
    cookie,
  );
  assert.equal(settings.status, 200);
  assert.deepEqual(await settings.json(), { model: 'test-model', effort: 'high', permission: 'auto' });
  // Unscoped paired phones can list workspaces and start new threads.
  const ws = await fetch(base(gateway) + '/api/workspaces', { headers: { Cookie: cookie } });
  assert.equal(ws.status, 200);
  const wsBody = await ws.json();
  assert.equal(wsBody.canCreate, true);
  assert.equal(wsBody.defaultCwd, '/tmp');
  const created = await post(gateway, '/api/threads', { cwd: '/tmp', title: '手机新建' }, cookie);
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.thread.name, '手机新建');
  assert.equal(createdBody.thread.cwd, '/tmp');
  const createdNoWs = await post(gateway, '/api/threads', { cwd: null, title: '不在项目中' }, cookie);
  assert.equal(createdNoWs.status, 201);
  const createdNoWsBody = await createdNoWs.json();
  assert.equal(createdNoWsBody.thread.name, '不在项目中');
  assert.equal(createdNoWsBody.thread.cwd, undefined);
});

test('the desktop code pairs after the link expires and is voided by wrong guesses', async (t) => {
  const gateway = await open(t);
  const { secret, code } = ticketFor(gateway, { threadId: 'a', code: '482913' });
  // Expire only the QR/link half of the ticket; the code stays valid.
  [...gateway.tickets.values()][0].expiry = Date.now() - 1;
  assert.equal((await post(gateway, '/api/pair', { ticket: secret })).status, 401);
  const granted = await post(gateway, '/api/pair', { code });
  assert.equal(granted.status, 200);
  assert.equal((await granted.json()).ok, true);
  const cookie = granted.headers.get('set-cookie').split(';')[0];
  const [device] = gateway.deviceList();
  assert.deepEqual(device.threadIds, ['a']);
  assert.equal((await post(gateway, '/api/pair', { code })).status, 401);
  const list = await fetch(base(gateway) + '/api/threads', { headers: { Cookie: cookie } });
  assert.deepEqual((await list.json()).data.map((v) => v.id), ['a']);

  // A wrong code counts against the live code; five mistakes void it.
  const next = ticketFor(gateway, { code: '777888' });
  for (let i = 0; i < 4; i++) {
    const wrong = await post(gateway, '/api/pair', { code: '000000' });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).error, 'WRONG_CODE');
  }
  assert.equal((await post(gateway, '/api/pair', { code: '000000' })).status, 401);
  assert.equal((await post(gateway, '/api/pair', { code: next.code })).status, 401);
  assert.equal((await post(gateway, '/api/pair', { ticket: next.secret })).status, 401);
  assert.equal((await post(gateway, '/api/pair', { code: '12345' })).status, 400);
});

test('repeated failed pairing attempts are rate limited', async (t) => {
  const gateway = await open(t);
  ticketFor(gateway, { code: '111111' });
  for (let i = 0; i < 20; i++) assert.equal((await post(gateway, '/api/pair', { code: '000000' })).status, 401);
  assert.equal((await post(gateway, '/api/pair', { code: '000000' })).status, 429);
});

test('devices are revoked and scoped; ticket registration is strict', async (t) => {
  const gateway = await open(t);
  const { cookie } = await pair(gateway, { threadId: 'a' });
  const [device] = gateway.deviceList();
  assert.deepEqual(device.threadIds, ['a']);
  const list = await fetch(base(gateway) + '/api/threads', { headers: { Cookie: cookie } });
  assert.deepEqual((await list.json()).data.map((v) => v.id), ['a']);
  assert.equal((await fetch(base(gateway) + '/api/threads/b', { headers: { Cookie: cookie } })).status, 404);
  // Models catalog is available to paired devices; media access is strictly scoped by thread.
  const models = await fetch(base(gateway) + '/api/models', { headers: { Cookie: cookie } });
  assert.equal(models.status, 200);
  assert.equal((await models.json()).defaultModel, 'test-model');
  const ownMedia = await fetch(base(gateway) + '/api/media/media-a-1234', { headers: { Cookie: cookie } });
  assert.equal(ownMedia.status, 200);
  assert.equal(ownMedia.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(base(gateway) + '/api/media/media-b-1234', { headers: { Cookie: cookie } })).status, 404);
  // Thread-scoped devices cannot list workspaces or create new threads.
  const scopedWs = await fetch(base(gateway) + '/api/workspaces', { headers: { Cookie: cookie } });
  assert.equal(scopedWs.status, 200);
  assert.deepEqual(await scopedWs.json(), { canCreate: false, defaultCwd: null, workspaces: [] });
  const deniedCreate = await post(gateway, '/api/threads', { cwd: '/tmp' }, cookie);
  assert.equal(deniedCreate.status, 403);
  assert.equal((await deniedCreate.json()).error, 'THREAD_CREATE_FORBIDDEN');
  // Events for another thread never reach this device's stream.
  const readFor = (ms) =>
    new Promise((resolve, reject) => {
      let text = '';
      const req = get(base(gateway) + '/api/events?threadId=a', { headers: { Cookie: cookie } }, (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (!text.includes('event: ready')) return;
          gateway.broadcast({ seq: 1, type: 'turn.started', threadId: 'a' });
          gateway.broadcast({ seq: 2, type: 'turn.started', threadId: 'b' });
        });
      });
      req.on('error', reject);
      setTimeout(() => {
        req.destroy();
        resolve(text);
      }, ms);
    });
  const text = await readFor(300);
  assert.match(text, /"threadId":"a"/);
  assert.doesNotMatch(text, /"threadId":"b"/);
  // Global persistent SSE (/api/events without threadId) also enforces device thread scope.
  const globalText = await new Promise((resolve, reject) => {
    let buf = '';
    const req = get(base(gateway) + '/api/events', { headers: { Cookie: cookie } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        if (!buf.includes('event: ready')) return;
        gateway.broadcast({ seq: 3, type: 'turn.started', threadId: 'a' });
        gateway.broadcast({ seq: 4, type: 'turn.started', threadId: 'b' });
      });
    });
    req.on('error', reject);
    setTimeout(() => {
      req.destroy();
      resolve(buf);
    }, 200);
  });
  assert.match(globalText, /"threadId":"a"/);
  assert.doesNotMatch(globalText, /"threadId":"b"/);
  assert.equal(gateway.deviceList().length, 1);
  gateway.revokeDevice(device.id);
  assert.equal(gateway.deviceList().length, 0);
  assert.equal((await fetch(base(gateway) + '/api/threads', { headers: { Cookie: cookie } })).status, 401);
  assert.throws(() => gateway.revokeDevice(device.id), { code: 'DEVICE_NOT_FOUND' });
  assert.throws(() => gateway.registerTicket('nope', { codeDigest: digestOf('123456') }), {
    code: 'INVALID_DIGEST',
  });
  assert.throws(() => gateway.registerTicket('a'.repeat(64), {}), { code: 'INVALID_DIGEST' });
  assert.throws(() => gateway.registerTicket('a'.repeat(64), { codeDigest: 'abc' }), {
    code: 'INVALID_DIGEST',
  });
});

test('paired device cookies persist across gateway restarts, renew on activity, and stay revoked', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-cookie-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessionFile = join(dir, 'devices.json');

  const first = await open(t, { sessionFile });
  const { secret } = ticketFor(first);
  const granted = await post(first, '/api/pair', { ticket: secret });
  assert.equal(granted.status, 200);
  const setCookie = granted.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict; Max-Age=2592000; Expires=/);
  const cookie = setCookie.split(';')[0];
  const [device] = first.deviceList();
  await first.close();

  // Reopen a new gateway instance backed by the same sessionFile: existing cookie still works.
  const second = await open(t, { sessionFile });
  assert.equal(second.deviceList().length, 1);
  assert.equal(second.deviceList()[0].id, device.id);
  const resumed = await fetch(base(second) + '/api/threads', { headers: { Cookie: cookie } });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.headers.get('set-cookie'), null, 'fresh cookie does not renew before 24h');

  // Simulate 25h elapsed since last renewal -> rolling cookie renewal emits a fresh Set-Cookie.
  second.devices.get(device.id).lastRenewedAt = Date.now() - 25 * 3600000;
  const renewed = await fetch(base(second) + '/api/threads', { headers: { Cookie: cookie } });
  assert.equal(renewed.status, 200);
  assert.match(renewed.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Max-Age=2592000; Expires=/);

  // Revoking removes the device from disk so a subsequent restart keeps it unauthorized.
  second.revokeDevice(device.id);
  await second.close();
  const third = await open(t, { sessionFile });
  assert.equal(third.deviceList().length, 0);
  assert.equal((await fetch(base(third) + '/api/threads', { headers: { Cookie: cookie } })).status, 401);
});

test('requests that do not match the gateway origin are rejected', async (t) => {
  const gateway = await open(t);
  const { cookie } = await pair(gateway);
  // Browsers send Origin on cross-site reads and writes; fetch() in Node does not.
  const raw = (method, path, headers, body) =>
    new Promise((resolve, reject) => {
      const req = request(base(gateway) + path, { method, headers }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  const json = JSON.stringify({ text: 'hi' });
  assert.equal(await raw('GET', '/api/threads', { Cookie: cookie }), 200);
  assert.equal(await raw('GET', '/api/threads', { Cookie: cookie, Origin: 'https://evil.example' }), 403);
  assert.equal(await raw('POST', '/api/threads/a/messages', { Cookie: cookie, 'Content-Type': 'application/json' }, json), 403);
  assert.equal(
    await raw('POST', '/api/threads/a/messages', { Cookie: cookie, Origin: 'https://evil.example', 'Content-Type': 'application/json' }, json),
    403,
  );
  assert.equal(
    await raw('POST', '/api/threads/a/messages', { Cookie: cookie, Origin: base(gateway), 'Content-Type': 'application/json' }, json),
    202,
    'the origin gate passed and the fake bridge accepted the message',
  );
});

test('LAN access requires TLS unless plain HTTP is explicitly allowed; 0.0.0.0 and private addresses work', async (t) => {
  assert.throws(() => new MobileGateway(null, { host: '192.168.1.20' }), { code: 'LAN_REQUIRES_TLS' });
  assert.throws(() => new MobileGateway(null, { host: '0.0.0.0' }), { code: 'LAN_REQUIRES_TLS' });
  assert.throws(() => new MobileGateway(null, { host: '8.8.8.8' }), { code: 'INVALID_HOST' });
  assert.throws(() => new MobileGateway(null, { host: 'example.com' }), { code: 'INVALID_HOST' });
  const plain = new MobileGateway(null, { host: '192.168.1.20', allowHttp: true });
  assert.equal(plain.cookie, 'codexLan');

  // Binding 0.0.0.0 serves both localhost/127.0.0.1 and local LAN interfaces while advertising a non-0.0.0.0 origin.
  const all = await open(t, { host: '0.0.0.0', allowHttp: true });
  assert.doesNotMatch(all.origin, /0\.0\.0\.0/);
  const { secret } = ticketFor(all);
  const localOrigin = `http://localhost:${all.port}`;
  const paired = await fetch(localOrigin + '/api/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: localOrigin },
    body: JSON.stringify({ ticket: secret }),
  });
  assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(localOrigin + '/api/threads', { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${all.port}/api/threads`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal(
    (await fetch(localOrigin + '/api/threads', { headers: { Cookie: cookie, Origin: 'https://evil.example' } })).status,
    403,
  );
});

test('a LAN key must be private to its owner; config and CLI resolution are strict', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-tls-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Stand-in content only: readTls checks ownership and mode before reading.
  const key = join(dir, 'tls-key');
  const cert = join(dir, 'tls-cert');
  writeFileSync(key, 'stand-in, not a private key', { mode: 0o644 });
  writeFileSync(cert, 'stand-in, not a certificate');
  assert.throws(() => readTls({ cert, key }), { code: 'TLS_KEY_TOO_OPEN' });
  chmodSync(key, 0o600);
  assert.deepEqual(Object.keys(readTls({ cert, key })), ['cert', 'key']);
  assert.throws(() => readTls({ cert, key: join(dir, 'missing.pem') }), { code: 'TLS_UNREADABLE' });
  // With TLS in place a LAN gateway can be configured.
  const gateway = new MobileGateway(null, { host: '192.168.1.20', port: 8787, tls: readTls({ cert, key }) });
  assert.equal(gateway.cookie, '__Host-codexLan');

  const config = join(dir, 'companion.json');
  assert.equal(loadConfig({ env: {}, path: config }).host, '127.0.0.1', 'loopback only by default');
  writeFileSync(config, JSON.stringify({ host: '192.168.1.20', cert, key, cwd: dir }));
  const loaded = loadConfig({ env: {}, path: config });
  assert.equal(loaded.cwd, dir);
  assert.equal(loaded.allowHttp, false);
  writeFileSync(config, JSON.stringify({ host: '192.168.1.20', allowHttp: true, cwd: dir }));
  assert.equal(loadConfig({ env: {}, path: config }).allowHttp, true);
  writeFileSync(config, JSON.stringify({ host: '192.168.1.20', allowHttp: 'yes', cwd: dir }));
  assert.throws(() => loadConfig({ env: {}, path: config }), { code: 'CONFIG_INVALID' });
  writeFileSync(config, JSON.stringify({ host: '192.168.1.20', cert, key, cwd: dir }));
  // An explicit codex path is the only candidate; nothing else may be launched.
  assert.equal(resolveCodex({ ...loaded, codex: dir }), null);
  assert.equal(resolveCodex({ ...loaded, codex: join(dir, 'none') }, { env: { PATH: dir } }), null);
  assert.equal(resolveCodex({ codex: process.execPath }), process.execPath);
});

test('the bundled QR encoder matches the original module', async () => {
  const require = createRequire(import.meta.url);
  const original = require('../../bridge/node_modules/qrcode-terminal/vendor/QRCode/index.js');
  const context = { window: {} };
  runInNewContext(bundleQrcode(), context);
  for (const text of ['https://192.168.1.20:8787/#pair=' + 'a'.repeat(43), 'https://127.0.0.1:1/#pair=short', '中文'])
    for (const level of [1, 0]) {
      const expected = new original(-1, level);
      expected.addData(text);
      expected.make();
      const actual = new context.window.__lanQrcode(-1, level);
      actual.addData(text);
      actual.make();
      assert.equal(actual.getModuleCount(), expected.getModuleCount());
      // Arrays from another realm are compared by value.
      assert.equal(JSON.stringify(actual.modules), JSON.stringify(expected.modules));
    }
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
