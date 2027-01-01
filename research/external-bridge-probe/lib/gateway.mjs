import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTLS } from 'node:https';
import { isIPv4 } from 'node:net';

const assets = new Map([
  ['/', 'index.html'],
  ['/app.js', 'app.js'],
  ['/app.css', 'app.css'],
]);
const secret = () => randomBytes(32).toString('base64url');
const ticketId = () => randomBytes(8).toString('base64url');
// A short code is text, so a leading zero survives being read aloud.
const shortCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
const isAccess = (v) => v === 'control' || v === 'read';
function equal(expected, actual) {
  if (!expected || typeof actual !== 'string') return false;
  const a = Buffer.from(expected),
    b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}
function fault(status, code) {
  throw Object.assign(new Error(code), { status, code });
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}
async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fault(415, 'JSON_REQUIRED');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 98304) fault(413, 'TOO_LARGE');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    fault(400, 'INVALID_JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fault(400, 'INVALID_JSON');
  return data;
}
// Only a coarse label reaches the desktop panel, never the raw user agent.
export function describeAgent(agent) {
  const ua = String(agent || '');
  const device = /iPad/.test(ua)
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? 'Android'
        : /Macintosh|Mac OS X/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : '未知设备';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Safari\//.test(ua)
            ? 'Safari'
            : '浏览器';
  return device + ' · ' + browser;
}
const publicDevice = (d) => ({
  id: d.id,
  name: d.name,
  access: d.access,
  threadIds: d.threadIds ? [...d.threadIds] : null,
  pairedAt: d.pairedAt,
  expiresAt: d.expiry,
});

// The panel registers only a SHA-256 digest of the pairing secret, which it
// generates on the Mac. No tool result, log or transcript ever holds the link.
export class MobileGateway {
  constructor(bridge, { host = '127.0.0.1', port = 0, tls } = {}) {
    if (!isIPv4(host) || !/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))
      throw Object.assign(Error('Use 127.0.0.1 or a specific private IPv4 address'), {
        code: 'INVALID_HOST',
      });
    if (host !== '127.0.0.1' && (!tls?.key || !tls.cert))
      throw Object.assign(Error('LAN access requires TLS'), { code: 'LAN_REQUIRES_TLS' });
    this.host = host;
    this.port = port;
    this.bridge = bridge;
    this.tls = tls;
    this.cookie = tls ? '__Host-codexLan' : 'codexLan';
    this.origin = null;
    this.streams = new Set();
    this.tickets = new Map();
    this.pending = new Map();
    this.devices = new Map();
    this.attempts = new Map();
    this.onEvent = (e) => this.broadcast(e);
  }
  async listen() {
    const serve = (req, res) =>
      this.handle(req, res).catch((e) => {
        if (res.headersSent) return res.destroy();
        json(res, e.status ?? 502, { error: e.status ? e.code : 'UPSTREAM_FAILURE' });
      });
    this.server = this.tls ? createTLS(this.tls, serve) : createServer(serve);
    try {
      await new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(this.port, this.host, resolve);
      });
    } catch (e) {
      if (e.code === 'EADDRINUSE') throw Object.assign(Error('Port is in use'), { code: 'PORT_IN_USE' });
      throw e;
    }
    this.port = this.server.address().port;
    this.origin = new URL((this.tls ? 'https' : 'http') + '://' + this.host + ':' + this.port).origin;
    this.bridge.on('event', this.onEvent);
    this.timer = setInterval(() => {
      this.sweep();
      for (const s of this.streams) {
        if (s.expiry <= Date.now()) s.res.end();
        else s.res.write(': heartbeat\n\n');
      }
    }, 15000);
    return { host: this.host, port: this.port, origin: this.origin };
  }
  registerTicket(digest, { access, threadIds } = {}) {
    if (!/^[0-9a-f]{64}$/.test(digest))
      throw Object.assign(Error('Expected a SHA-256 digest'), { code: 'INVALID_DIGEST' });
    if (!isAccess(access)) throw Object.assign(Error('Unknown access level'), { code: 'INVALID_ACCESS' });
    this.sweep();
    if (this.tickets.size >= 4) fault(429, 'TOO_MANY_TICKETS');
    const expiry = Date.now() + 90000;
    this.tickets.set(digest, { expiry, access, threadIds: threadIds ? [...new Set(threadIds)] : null });
    return { expiry };
  }
  cancelTicket(digest) {
    this.tickets.delete(digest);
  }
  pendingList() {
    this.sweep();
    // The short code is deliberately absent: the user reads it off the phone.
    return [...this.pending.values()].map(({ code, digest, device, ...rest }) => rest);
  }
  confirmPending(id, answer) {
    this.sweep();
    const p = this.pending.get(id);
    if (!p) fault(409, 'PAIRING_EXPIRED');
    if (!/^\d{6}$/.test(String(answer ?? '')) || !equal(p.code, String(answer))) {
      if (++p.attempts >= 5) this.pending.delete(id);
      fault(400, 'WRONG_CODE');
    }
    if (this.devices.size >= 5) fault(429, 'TOO_MANY_DEVICES');
    const device = {
      id: ticketId(),
      session: secret(),
      name: p.name,
      access: p.access,
      threadIds: p.threadIds,
      pairedAt: Date.now(),
      expiry: Date.now() + 8 * 3600000,
    };
    this.devices.set(device.id, device);
    p.device = device.id;
    return publicDevice(device);
  }
  rejectPending(id) {
    if (!this.pending.delete(id)) fault(409, 'PAIRING_EXPIRED');
  }
  deviceList() {
    this.sweep();
    return [...this.devices.values()].map(publicDevice);
  }
  revokeDevice(id) {
    const device = this.devices.get(id);
    if (!device) fault(404, 'DEVICE_NOT_FOUND');
    this.#drop(device);
  }
  #drop(device) {
    this.devices.delete(device.id);
    for (const s of [...this.streams]) if (s.device === device) s.res.destroy();
  }
  sweep() {
    const now = Date.now();
    for (const [key, t] of this.tickets) if (t.expiry <= now) this.tickets.delete(key);
    for (const [key, p] of this.pending) if (p.expiry <= now) this.pending.delete(key);
    for (const d of [...this.devices.values()]) if (d.expiry <= now) this.#drop(d);
  }
  async close() {
    this.bridge.off('event', this.onEvent);
    clearInterval(this.timer);
    for (const s of this.streams) s.res.end();
    this.streams.clear();
    this.tickets.clear();
    this.pending.clear();
    this.devices.clear();
    this.origin = null;
    if (!this.server) return;
    const stopped = new Promise((resolve) => this.server.close(resolve));
    this.server.closeAllConnections();
    await stopped;
  }

  async handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (
      req.headers.host !== new URL(this.origin).host ||
      (req.headers.origin && req.headers.origin !== this.origin)
    )
      fault(403, 'UNTRUSTED_ORIGIN');
    const url = new URL(req.url, this.origin);
    const path = url.pathname,
      get = req.method === 'GET',
      post = req.method === 'POST';
    if (get && assets.has(path)) {
      const type = path === '/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css';
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(readFileSync(new URL('../public/' + assets.get(path), import.meta.url)));
    }
    if (post && path === '/api/pair') return this.#pair(req, res);
    const device = this.#device(req);
    if (!device) fault(401, 'UNAUTHORIZED');
    // Browsers send Origin on writes only; this is what stops cross-site posts.
    if (post && req.headers.origin !== this.origin) fault(403, 'ORIGIN_REQUIRED');
    const control = () => {
      if (device.access !== 'control') fault(403, 'READ_ONLY');
    };
    const readAction = async () => {
      const data = await body(req);
      // The device may have been revoked while this request was uploading.
      if (this.devices.get(device.id) !== device) fault(401, 'UNAUTHORIZED');
      return data;
    };
    const b = this.bridge;
    if (get && path === '/api/health')
      return json(res, 200, {
        connected: b.client.initialized,
        readOnly: device.access !== 'control',
      });
    if (!b.client.initialized) fault(503, 'DISCONNECTED');
    // A device only ever sees the threads its pairing ticket allowed.
    const allowed = (id) => b.threads.has(id) && (!device.threadIds || device.threadIds.includes(id));
    if (get && path === '/api/threads')
      return json(res, 200, {
        data: (await b.listThreads())
          .filter((t) => allowed(t.id))
          .map((t) => ({ ...t, readOnly: device.access !== 'control' })),
      });
    if (get && path === '/api/events') {
      const threadId = url.searchParams.get('threadId');
      if (!allowed(threadId)) fault(409, 'NOT_ATTACHED');
      if ([...this.streams].filter((s) => s.device === device).length >= 4) fault(429, 'TOO_MANY_STREAMS');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Accel-Buffering': 'no',
      });
      const stream = { threadId, res, device, expiry: device.expiry };
      this.streams.add(stream);
      res.on('close', () => this.streams.delete(stream));
      res.write('retry: 2000\nevent: ready\ndata: ' + JSON.stringify({ seq: b.sequence }) + '\n\n');
      return;
    }
    const route = path.match(/^\/api\/threads\/([a-zA-Z0-9_-]{1,128})(?:\/([a-z]+))?$/);
    if (route) {
      const [, id, act] = route;
      if (!allowed(id)) fault(404, 'NOT_FOUND');
      if (get && !act) return json(res, 200, await b.snapshot(id));
      if (get && act === 'approvals') return json(res, 200, { data: b.pendingApprovals(id) });
      if (post && act) {
        control();
        const d = await readAction();
        if (act === 'attach') return json(res, 200, await b.attachThread(id));
        if (act === 'messages') return json(res, 202, await b.sendMessage(id, d.text));
        if (act === 'steer') return json(res, 202, await b.steer(id, d.expectedTurnId, d.text));
        if (act === 'interrupt') return json(res, 202, await b.interrupt(id, d.turnId));
      }
    }
    const approval = path.match(/^\/api\/approvals\/([a-zA-Z0-9_-]+)$/);
    if (post && approval) {
      control();
      const d = await readAction();
      const entry = [...b.requests.values()].find((r) => r.card.requestId === approval[1]);
      if (!entry || !allowed(entry.card.threadId)) fault(409, 'APPROVAL_NOT_PENDING');
      return json(res, 202, b.decideApproval(approval[1], d.decision));
    }
    fault(404, 'NOT_FOUND');
  }

  async #pair(req, res) {
    const now = Date.now();
    for (const [key, a] of this.attempts) if (a.reset <= now) this.attempts.delete(key);
    const { ticket } = await body(req);
    if (typeof ticket !== 'string' || !/^[\w-]{43}$/.test(ticket)) fault(400, 'INVALID_TICKET');
    const digest = createHash('sha256').update(ticket).digest('hex');
    this.sweep();
    let p = [...this.pending.values()].find((v) => v.digest === digest);
    if (!p) {
      const t = this.tickets.get(digest);
      // Only real redemption attempts are rate limited, not status polls.
      const address = req.socket.remoteAddress;
      if (!this.attempts.has(address))
        this.attempts.set(address, { count: 0, reset: now + 60000 });
      const attempt = this.attempts.get(address);
      if (!t) {
        if (++attempt.count > 20) fault(429, 'TOO_MANY_ATTEMPTS');
        fault(401, 'PAIR_EXPIRED');
      }
      if (this.pending.size >= 4) fault(429, 'TOO_MANY_PENDING');
      this.tickets.delete(digest);
      p = {
        id: ticketId(),
        digest,
        code: shortCode(),
        expiry: now + 120000,
        access: t.access,
        threadIds: t.threadIds,
        name: describeAgent(req.headers['user-agent']),
        attempts: 0,
        device: null,
      };
      this.pending.set(p.id, p);
    }
    if (!p.device) {
      // The phone shows the code; the Mac user types it. The panel never sees it.
      return json(res, 200, { pending: true, code: p.code });
    }
    const device = this.devices.get(p.device);
    this.pending.delete(p.id);
    if (!device) fault(401, 'PAIR_EXPIRED');
    res.setHeader(
      'Set-Cookie',
      this.cookie +
        '=' +
        device.session +
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' +
        (this.tls ? '; Secure' : ''),
    );
    return json(res, 200, { ok: true });
  }
  #device(req) {
    const cookie = req.headers.cookie?.split(/;\s*/).find((v) => v.startsWith(this.cookie + '='));
    const session = cookie?.slice(this.cookie.length + 1);
    if (!session) return null;
    for (const d of this.devices.values()) if (equal(d.session, session)) return d;
    return null;
  }
  broadcast(event) {
    const wire = 'id: ' + event.seq + '\nevent: bridge\ndata: ' + JSON.stringify(event) + '\n\n';
    for (const { threadId, res, expiry } of this.streams) {
      if (event.threadId !== threadId && event.type !== 'connection.disconnected') continue;
      if (expiry <= Date.now() || res.writableLength > 512 * 1024) {
        res.destroy();
        continue;
      }
      res.write(wire);
      if (event.type === 'connection.disconnected') res.end();
    }
  }
}
