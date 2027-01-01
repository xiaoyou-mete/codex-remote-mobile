import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTLS } from 'node:https';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { homedir } from 'node:os';
import { basename, dirname } from 'node:path';
const debug = (...args) => { if (!process.env.CODEX_LAN_DEBUG) return; const line = '[gateway] ' + args.map((v) => typeof v === 'string' ? v : JSON.stringify(v)).join(' ') + '\n'; process.stderr.write(line); if (process.env.CODEX_LAN_DEBUG_LOG) appendFileSync(process.env.CODEX_LAN_DEBUG_LOG, line); };

const PRIVATE_IPV4_RE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const FAKE_IP_RE = /^198\.1[89]\./;
function localPrivateIPv4s() {
  const found = [];
  let ifaces;
  try {
    ifaces = networkInterfaces();
  } catch {
    return found;
  }
  for (const [name, addrs] of Object.entries(ifaces || {})) {
    if (/^(lo|utun|tun|tap|awdl|llw|bridge)/i.test(name)) continue;
    for (const addr of addrs || []) {
      const fam = addr.family === 'IPv4' || addr.family === 4;
      if (!fam || addr.internal || !addr.address) continue;
      if (FAKE_IP_RE.test(addr.address) || !PRIVATE_IPV4_RE.test(addr.address)) continue;
      found.push({ name, address: addr.address });
    }
  }
  found.sort((a, b) => {
    const score = (n) => (n === 'en0' ? 0 : /^en\d+$/i.test(n) ? 1 : 2);
    return score(a.name) - score(b.name) || a.name.localeCompare(b.name);
  });
  return [...new Set(found.map((item) => item.address))];
}
function detectLanHost() {
  return localPrivateIPv4s()[0] || '127.0.0.1';
}

const assets = new Map([
  ['/', 'index.html'],
  ['/app.js', 'app.js'],
  ['/app.css', 'app.css'],
]);
export function parseMediaRange(value, size) {
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  if (value == null || value === '') return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(value).trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1, partial: true };
  }
  const start = Number(match[1]);
  let end = match[2] ? Number(match[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  end = Math.min(end, size - 1);
  return { start, end, partial: true };
}
function attachmentDisposition(filePath) {
  const name = basename(String(filePath || '')) || 'video';
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
const secret = () => randomBytes(32).toString('base64url');
const ticketId = () => randomBytes(8).toString('base64url');
const TICKET_TTL = 90000;
const CODE_TTL = 600000;
const CODE_ATTEMPTS = 5;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days (aligned with Antigravity)
const SESSION_RENEW_INTERVAL_MS = 24 * 60 * 60 * 1000; // rolling 24h renewal
const MAX_DEVICES = 10;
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
const finiteNumber = (value) => {
  if (value == null || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};
function hasUsageWindow(window) {
  return Boolean(window && Object.values(window).some((value) => value !== null && value !== undefined));
}
function normalizeUsageWindow(value) {
  if (!value || typeof value !== 'object') return null;
  const usedPercent = finiteNumber(value.used_percent ?? value.usedPercent);
  const windowMinutes = finiteNumber(
    value.window_minutes ?? value.windowMinutes ?? value.windowDurationMins ?? value.window_duration_mins,
  );
  const resetsAt = finiteNumber(value.resets_at ?? value.resetsAt ?? value.resetsAtMs);
  if (usedPercent == null && windowMinutes == null && resetsAt == null) return null;
  return {
    usedPercent,
    windowMinutes,
    resetsAtMs: resetsAt != null ? (resetsAt > 1e12 ? resetsAt : resetsAt * 1000) : null,
  };
}
function normalizeRateLimits(rateLimits, updatedAt) {
  if (!rateLimits || typeof rateLimits !== 'object') return null;
  const usage = {
    limitId: rateLimits.limit_id || rateLimits.limitId || '',
    planType: rateLimits.plan_type || rateLimits.planType || '',
    primary: normalizeUsageWindow(rateLimits.primary),
    secondary: normalizeUsageWindow(rateLimits.secondary),
    credits: rateLimits.credits && typeof rateLimits.credits === 'object'
      ? {
          hasCredits: Boolean(rateLimits.credits.has_credits ?? rateLimits.credits.hasCredits),
          unlimited: Boolean(rateLimits.credits.unlimited),
          balance: rateLimits.credits.balance ?? null,
        }
      : null,
    updatedAt: updatedAt || rateLimits.updatedAt || rateLimits.updated_at || null,
  };
  return hasUsageWindow(usage.primary) || hasUsageWindow(usage.secondary) || usage.credits || usage.planType ? usage : null;
}
function pickRateLimitSnapshot(raw, fallbackPlanType = '') {
  if (!raw || typeof raw !== 'object') return null;
  const byId = raw.rateLimitsByLimitId || raw.rate_limits_by_limit_id;
  const updatedAt = raw.updatedAt || raw.updated_at || null;
  const candidates = [
    byId?.codex,
    raw.rateLimits,
    raw.rate_limits,
    raw.usage,
    ...(byId && typeof byId === 'object' ? Object.values(byId) : []),
    raw,
  ];
  let fallback = null;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const normalized = normalizeRateLimits(candidate, updatedAt);
    if (!normalized) continue;
    if (!normalized.planType && fallbackPlanType) normalized.planType = fallbackPlanType;
    if (hasUsageWindow(normalized.primary) || hasUsageWindow(normalized.secondary)) return normalized;
    if (!fallback) fallback = normalized;
  }
  return fallback;
}
function latestRolloutFile(root, depth = 0) {
  if (depth > 4 || !existsSync(root)) return null;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return null; }
  let latest = null;
  for (const entry of entries) {
    const file = `${root}/${entry.name}`;
    if (entry.isDirectory()) {
      const nested = latestRolloutFile(file, depth + 1);
      if (nested && (!latest || nested.mtimeMs > latest.mtimeMs)) latest = nested;
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try {
        const mtimeMs = statSync(file).mtimeMs;
        if (!latest || mtimeMs > latest.mtimeMs) latest = { file, mtimeMs };
      } catch {}
    }
  }
  return latest;
}
function rolloutFiles(root, depth = 0, files = []) {
  if (depth > 4 || !existsSync(root)) return files;
  let entries;
  try { entries = readdirSync(root, { withFileTypes: true }); } catch { return files; }
  for (const entry of entries) {
    const file = `${root}/${entry.name}`;
    if (entry.isDirectory()) rolloutFiles(file, depth + 1, files);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      try { files.push({ file, mtimeMs: statSync(file).mtimeMs }); } catch {}
    }
  }
  return files;
}
function readLatestRateLimitsFromRollout(file) {
  let stat;
  try { stat = statSync(file); } catch { return null; }
  if (!stat.size) return null;
  const bytes = Math.min(stat.size, 256 * 1024);
  const start = Math.max(0, stat.size - bytes);
  const fd = openSync(file, 'r');
  let fallback = null;
  try {
    const buffer = Buffer.alloc(bytes);
    const readBytes = readSync(fd, buffer, 0, bytes, start);
    const lines = buffer.subarray(0, readBytes).toString('utf8').split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]);
        if (entry.type === 'event_msg' && entry.payload?.type === 'token_count') {
          const usage = normalizeRateLimits(entry.payload.rate_limits, entry.timestamp);
          if (!usage || (!hasUsageWindow(usage.primary) && !hasUsageWindow(usage.secondary))) continue;
          if (!usage.limitId || usage.limitId === 'codex') return usage;
          if (!fallback) fallback = usage;
        }
      } catch {}
    }
  } finally {
    closeSync(fd);
  }
  return fallback;
}
function readLocalRateLimits() {
  const home = process.env.CODEX_HOME || `${homedir()}/.codex`;
  const files = rolloutFiles(`${home}/sessions`).sort((a, b) => b.mtimeMs - a.mtimeMs);
  let best = null;
  let bestTs = -Infinity;
  const scanLimit = Math.min(files.length, 30);
  for (let i = 0; i < files.length; i += 1) {
    if (i >= scanLimit && best) break;
    const usage = readLatestRateLimitsFromRollout(files[i].file);
    if (!usage) continue;
    const parsedTs = Date.parse(usage.updatedAt || '');
    const ts = Number.isFinite(parsedTs) ? parsedTs : files[i].mtimeMs;
    const bestIsCodex = best && (!best.limitId || best.limitId === 'codex');
    const curIsCodex = !usage.limitId || usage.limitId === 'codex';
    if (!best || (curIsCodex && !bestIsCodex) || (curIsCodex === bestIsCodex && ts > bestTs)) {
      best = usage;
      bestTs = ts;
    }
  }
  return best;
}
function readLatestContextUsageFromRollout(file) {
  let stat;
  try { stat = statSync(file); } catch { return null; }
  const bytes = Math.min(stat.size, 256 * 1024);
  let read;
  try { read = readFileSync(file, { encoding: null, flag: 'r' }); } catch { return null; }
  const lines = read.subarray(Math.max(0, read.length - bytes)).toString('utf8').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const entry = JSON.parse(lines[i]);
      if (entry.type !== 'event_msg' || entry.payload?.type !== 'token_count') continue;
      const info = entry.payload.info;
      const last = info?.last_token_usage || info?.total_token_usage;
      const usedTokens = Number(last?.input_tokens ?? last?.total_tokens);
      const contextWindow = Number(info?.model_context_window);
      if (!Number.isFinite(usedTokens) || !Number.isFinite(contextWindow) || contextWindow <= 0) continue;
      return {
        usedTokens: Math.max(0, Math.round(usedTokens)),
        contextWindow: Math.round(contextWindow),
        usedPercent: Math.min(100, Math.max(0, Math.round((usedTokens / contextWindow) * 1000) / 10)),
        updatedAt: entry.timestamp || null,
      };
    } catch {}
  }
  return null;
}
function readLocalContextUsage() {
  const home = process.env.CODEX_HOME || `${homedir()}/.codex`;
  const latest = latestRolloutFile(`${home}/sessions`);
  return latest ? readLatestContextUsageFromRollout(latest.file) : null;
}
export function parseDesktopShowContextWindowUsage(text, fallback = true) {
  if (typeof text !== 'string') return fallback;
  let inDesktop = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      inDesktop = /^\[\s*desktop\s*\]\s*(?:#.*)?$/.test(line);
      continue;
    }
    if (!inDesktop) continue;
    const match = line.match(/^(?:show-context-window-usage|"show-context-window-usage"|'show-context-window-usage')\s*=\s*(true|false)\s*(?:#.*)?$/);
    if (match) return match[1] === 'true';
  }
  return fallback;
}
function readDesktopShowContextWindowUsage() {
  const home = process.env.CODEX_HOME || `${homedir()}/.codex`;
  try {
    return parseDesktopShowContextWindowUsage(readFileSync(`${home}/config.toml`, 'utf8'));
  } catch {
    return true;
  }
}
export function accountView(result, fallbackUsage = null, rateLimitsResult = null) {
  const account = result?.account && typeof result.account === 'object' ? result.account : {};
  const accountPlan = account.plan_type || account.planType || account.plan || '';
  const liveUsage =
    pickRateLimitSnapshot(rateLimitsResult, accountPlan) ||
    pickRateLimitSnapshot(result, accountPlan) ||
    pickRateLimitSnapshot(account, accountPlan);
  const liveHasWindows = Boolean(liveUsage && (hasUsageWindow(liveUsage.primary) || hasUsageWindow(liveUsage.secondary)));
  const usage = liveHasWindows
    ? {
        ...liveUsage,
        planType: liveUsage.planType || accountPlan || fallbackUsage?.planType || '',
      }
    : liveUsage
      ? {
          ...fallbackUsage,
          ...liveUsage,
          planType: liveUsage.planType || accountPlan || fallbackUsage?.planType || '',
          primary: hasUsageWindow(liveUsage.primary) ? liveUsage.primary : fallbackUsage?.primary || null,
          secondary: hasUsageWindow(liveUsage.secondary) ? liveUsage.secondary : fallbackUsage?.secondary || null,
          credits: liveUsage.credits || fallbackUsage?.credits || null,
        }
      : fallbackUsage;
  const plan = usage?.planType || accountPlan;
  const label = account.name || account.email || account.label || 'Codex';
  return {
    user: { label, email: account.email || '' },
    plan: { type: String(plan).toLowerCase(), label: String(plan || '').replace(/^./, (c) => c.toUpperCase()) },
    usage,
    context: readLocalContextUsage(),
  };
}
async function body(req, maxBytes = 98304) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fault(415, 'JSON_REQUIRED');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) fault(413, 'TOO_LARGE');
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
  threadIds: d.threadIds ? [...d.threadIds] : null,
  pairedAt: d.pairedAt,
  expiresAt: d.expiry,
});

// The panel registers only SHA-256 digests of the pairing link secret and the
// six-digit code it generates on the Mac. No tool result, log or transcript
// ever holds either secret. Scanning the link pairs directly; the code keeps
// working after the link expires.
export class MobileGateway {
  constructor(bridge, { host = '127.0.0.1', port = 0, tls, allowHttp = false, sync, list, create, sessionFile = null } = {}) {
    if (!isIPv4(host) || !/^(0\.0\.0\.0$|127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))
      throw Object.assign(Error('Use 0.0.0.0, 127.0.0.1 or a specific private IPv4 address'), {
        code: 'INVALID_HOST',
      });
    if (host !== '127.0.0.1' && (!tls?.key || !tls.cert) && allowHttp !== true)
      throw Object.assign(Error('LAN access requires TLS'), { code: 'LAN_REQUIRES_TLS' });
    this.host = host;
    this.port = port;
    this.bridge = bridge;
    this.sync = typeof sync === 'function' ? sync : null;
    this.list = typeof list === 'function' ? list : null;
    this.create = typeof create === 'function' ? create : null;
    this.tls = tls;
    this.sessionFile = typeof sessionFile === 'string' && sessionFile ? sessionFile : null;
    this.cookie = tls ? '__Host-codexLan' : 'codexLan';
    this.origin = null;
    this.streams = new Set();
    this.tickets = new Map();
    this.devices = new Map();
    this.attempts = new Map();
    this.onEvent = (e) => this.broadcast(e);
    this.#loadDevices();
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
    const advertisedHost = this.host === '0.0.0.0' ? detectLanHost() : this.host;
    this.origin = new URL((this.tls ? 'https' : 'http') + '://' + advertisedHost + ':' + this.port).origin;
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
  registerTicket(digest, { threadIds, codeDigest } = {}) {
    if (!/^[0-9a-f]{64}$/.test(digest))
      throw Object.assign(Error('Expected a SHA-256 digest'), { code: 'INVALID_DIGEST' });
    if (!/^[0-9a-f]{64}$/.test(codeDigest ?? ''))
      throw Object.assign(Error('Expected a SHA-256 code digest'), { code: 'INVALID_DIGEST' });
    this.sweep();
    if (this.tickets.size >= 4) fault(429, 'TOO_MANY_TICKETS');
    const now = Date.now();
    this.tickets.set(digest, {
      digest,
      codeDigest,
      expiry: now + TICKET_TTL,
      codeExpiry: now + CODE_TTL,
      threadIds: threadIds ? [...new Set(threadIds)] : null,
      attempts: 0,
    });
    return { expiry: now + TICKET_TTL, codeExpiry: now + CODE_TTL };
  }
  cancelTicket(digest) {
    this.tickets.delete(digest);
  }
  #failedAttempt(address) {
    let a = this.attempts.get(address);
    if (!a) {
      a = { count: 0, reset: Date.now() + 60000 };
      this.attempts.set(address, a);
    }
    if (++a.count > 20) fault(429, 'TOO_MANY_ATTEMPTS');
  }
  #buildCookie(session, expiry, now = Date.now()) {
    const maxAge = Math.max(0, Math.floor((expiry - now) / 1000));
    const expires = new Date(expiry).toUTCString();
    return (
      this.cookie +
      '=' +
      session +
      '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
      maxAge +
      '; Expires=' +
      expires +
      (this.tls ? '; Secure' : '')
    );
  }
  #loadDevices() {
    if (!this.sessionFile || !existsSync(this.sessionFile)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.sessionFile, 'utf8'));
      const list = Array.isArray(parsed?.devices) ? parsed.devices : [];
      const now = Date.now();
      let pruned = false;
      for (const d of list) {
        if (
          !d ||
          typeof d.id !== 'string' ||
          typeof d.session !== 'string' ||
          typeof d.expiry !== 'number' ||
          d.expiry <= now
        ) {
          pruned = true;
          continue;
        }
        this.devices.set(d.id, {
          id: d.id,
          session: d.session,
          name: typeof d.name === 'string' ? d.name : '未知设备 · 浏览器',
          threadIds: Array.isArray(d.threadIds) ? d.threadIds.filter((v) => typeof v === 'string') : null,
          pairedAt: typeof d.pairedAt === 'number' ? d.pairedAt : now,
          lastRenewedAt: typeof d.lastRenewedAt === 'number' ? d.lastRenewedAt : d.pairedAt || now,
          expiry: d.expiry,
        });
      }
      if (pruned) this.#saveDevices();
    } catch {}
  }
  #saveDevices() {
    if (!this.sessionFile) return;
    try {
      mkdirSync(dirname(this.sessionFile), { recursive: true, mode: 0o700 });
      const tmp = this.sessionFile + '.tmp-' + process.pid + '-' + randomBytes(4).toString('hex');
      const payload = JSON.stringify({ version: 1, devices: [...this.devices.values()] }, null, 2) + '\n';
      writeFileSync(tmp, payload, { mode: 0o600 });
      renameSync(tmp, this.sessionFile);
    } catch {}
  }
  #issueDevice(ticket, req, res) {
    this.sweep();
    if (this.devices.size >= MAX_DEVICES) fault(429, 'TOO_MANY_DEVICES');
    this.tickets.delete(ticket.digest);
    const now = Date.now();
    const device = {
      id: ticketId(),
      session: secret(),
      name: describeAgent(req.headers['user-agent']),
      threadIds: ticket.threadIds,
      pairedAt: now,
      lastRenewedAt: now,
      expiry: now + SESSION_TTL_MS,
    };
    this.devices.set(device.id, device);
    this.#saveDevices();
    res.setHeader('Set-Cookie', this.#buildCookie(device.session, device.expiry, now));
    return json(res, 200, { ok: true });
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
    this.#saveDevices();
    for (const s of [...this.streams]) if (s.device === device) s.res.destroy();
  }
  sweep() {
    const now = Date.now();
    // An expired link stays available through its pairing code until codeExpiry.
    for (const [key, t] of this.tickets) if (t.expiry <= now && t.codeExpiry <= now) this.tickets.delete(key);
    for (const d of [...this.devices.values()]) if (d.expiry <= now) this.#drop(d);
  }
  async close() {
    this.bridge.off('event', this.onEvent);
    clearInterval(this.timer);
    for (const s of this.streams) s.res.end();
    this.streams.clear();
    this.tickets.clear();
    if (!this.sessionFile) this.devices.clear();
    this.origin = null;
    if (!this.server) return;
    const stopped = new Promise((resolve) => this.server.close(resolve));
    this.server.closeAllConnections();
    await stopped;
  }

  #expectedOrigin(req) {
    const scheme = this.tls ? 'https' : 'http';
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    const defaultHost = new URL(this.origin).host.toLowerCase();
    if (this.host !== '0.0.0.0') {
      return rawHost === defaultHost ? this.origin : null;
    }
    const port = String(this.port);
    const allowedHosts = new Set([
      defaultHost,
      `localhost:${port}`,
      `127.0.0.1:${port}`,
      `[::1]:${port}`,
      ...localPrivateIPv4s().map((ip) => `${ip}:${port}`),
    ]);
    if ((!this.tls && port === '80') || (this.tls && port === '443')) {
      allowedHosts.add('localhost');
      allowedHosts.add('127.0.0.1');
      allowedHosts.add('[::1]');
      for (const ip of localPrivateIPv4s()) allowedHosts.add(ip);
    }
    if (!allowedHosts.has(rawHost)) return null;
    return `${scheme}://${rawHost}`;
  }

  async handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' http: https: blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const expectedOrigin = this.#expectedOrigin(req);
    if (!expectedOrigin || (req.headers.origin && req.headers.origin.toLowerCase() !== expectedOrigin))
      fault(403, 'UNTRUSTED_ORIGIN');
    const url = new URL(req.url, expectedOrigin);
    const path = url.pathname,
      get = req.method === 'GET',
      head = req.method === 'HEAD',
      post = req.method === 'POST';
    if (get && assets.has(path)) {
      const type = path === '/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css';
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(readFileSync(new URL('../public/' + assets.get(path), import.meta.url)));
    }
    if (post && path === '/api/pair') return this.#pair(req, res);
    const device = this.#device(req);
    if (!device) fault(401, 'UNAUTHORIZED');
    // Rolling 30-day cookie renewal (refreshes once per 24h while active).
    const now = Date.now();
    if (now - (device.lastRenewedAt || device.pairedAt) >= SESSION_RENEW_INTERVAL_MS) {
      device.lastRenewedAt = now;
      device.expiry = now + SESSION_TTL_MS;
      this.#saveDevices();
      res.setHeader('Set-Cookie', this.#buildCookie(device.session, device.expiry, now));
    }
    // Browsers send Origin on writes only; this is what stops cross-site posts.
    if (post && req.headers.origin?.toLowerCase() !== expectedOrigin) fault(403, 'ORIGIN_REQUIRED');
    const readAction = async (maxBytes = 98304) => {
      const data = await body(req, maxBytes);
      // The device may have been revoked while this request was uploading.
      if (this.devices.get(device.id) !== device) fault(401, 'UNAUTHORIZED');
      return data;
    };
    const b = this.bridge;
    if (get && path === '/api/health') return json(res, 200, { connected: b.client.initialized });
    if (!b.client.initialized) fault(503, 'DISCONNECTED');
    if (get && path === '/api/account') {
      let result = null;
      let rateLimitsResult = null;
      await Promise.all([
        b.client.request('account/read', { refreshToken: false }, { timeoutMs: 3000 }).then((r) => { result = r; }).catch(() => {}),
        b.client.request('account/rateLimits/read', {}, { timeoutMs: 3000 }).then((r) => { rateLimitsResult = r; }).catch(() => {}),
      ]);
      const fallbackUsage = pickRateLimitSnapshot(rateLimitsResult) ? null : readLocalRateLimits();
      return json(res, 200, accountView(result, fallbackUsage, rateLimitsResult));
    }
    if (get && path === '/api/preferences') {
      return json(res, 200, { showContextWindowUsage: readDesktopShowContextWindowUsage() });
    }
    // A device only ever sees the threads its pairing ticket allowed. In
    // shared desktop mode historical threads are listed from scope and only
    // resumed/watched when the phone actually selects one.
    const allowed = (id) => {
      const result = this.#isAllowed(device, id);
      debug('allowed', { requestThreadId: id, deviceId: device.id, result });
      return result;
    };
    const ensureAllowed = async (id) => {
      if (allowed(id)) return true;
      if (this.sync) await this.sync().catch(() => {});
      return allowed(id);
    };
    const attach = async (id) => {
      if (!b.threads.has(id) && b.scope?.has?.(id) === true) {
        try {
          await b.attachThread(id);
        } catch {
          fault(404, 'NOT_FOUND');
        }
      }
    };
    if (get && path === '/api/threads') {
      if (this.sync) await this.sync().catch(() => {});
      const pendingByThread = new Map();
      for (const entry of b.requests?.values?.() ?? []) {
        const tid = entry.card?.threadId;
        if (tid) pendingByThread.set(tid, (pendingByThread.get(tid) ?? 0) + 1);
      }
      return json(res, 200, {
        data: (await (this.list ? this.list() : b.listThreads()))
          .filter((t) => allowed(t.id))
          .map((t) => {
            const pendingApprovals = pendingByThread.get(t.id) ?? 0;
            return pendingApprovals ? { ...t, pendingApprovals } : t;
          }),
      });
    }
    if (get && path === '/api/models') {
      return json(res, 200, b.listModels ? await b.listModels() : { models: [] });
    }
    if (get && path === '/api/workspaces') {
      const canCreate =
        !device.threadIds && (typeof this.create === 'function' || typeof b.createThread === 'function');
      if (!canCreate) return json(res, 200, { canCreate: false, defaultCwd: null, workspaces: [] });
      if (this.sync) await this.sync().catch(() => {});
      const scratchRoot = typeof b.scratchRoot === 'string' && b.scratchRoot.trim()
        ? b.scratchRoot.trim().replace(/[\\/]+$/, '')
        : null;
      const isScratch = (key) => {
        if (!scratchRoot) return false;
        const a = key.replace(/\\/g, '/').toLowerCase();
        const r = scratchRoot.replace(/\\/g, '/').toLowerCase();
        return a === r || a.startsWith(r + '/');
      };
      const seen = new Set();
      const workspaces = [];
      const pushWs = (p, name, projectId) => {
        if (typeof p !== 'string' || !p.trim()) return;
        const key = p.trim().replace(/[\\/]+$/, '') || p.trim();
        if (key === '/' || isScratch(key) || seen.has(key)) return;
        seen.add(key);
        workspaces.push({
          path: key,
          name: name || key.split(/[\\/]/).at(-1) || key,
          ...(projectId ? { projectId } : {}),
        });
      };
      const rawWs = await b.listWorkspaces?.().catch(() => null);
      const authoritative = Boolean(rawWs && !Array.isArray(rawWs) && rawWs.authoritative);
      const listedWs = Array.isArray(rawWs) ? rawWs : Array.isArray(rawWs?.workspaces) ? rawWs.workspaces : [];
      if (authoritative) {
        for (const w of listedWs) pushWs(w.path, w.name, w.projectId);
      } else {
        if (b.defaultCwd) pushWs(b.defaultCwd);
        const threadItems = await (this.list ? this.list() : b.listThreads()).catch(() => []);
        for (const t of threadItems || []) {
          if (allowed(t.id) && t.cwd) pushWs(t.cwd);
        }
        for (const w of listedWs) pushWs(w.path, w.name, w.projectId);
      }
      const defaultCwd =
        (b.defaultCwd && (!authoritative || seen.has(b.defaultCwd.trim().replace(/[\\/]+$/, '')))
          ? b.defaultCwd
          : null) ||
        workspaces[0]?.path ||
        null;
      return json(res, 200, {
        canCreate: true,
        defaultCwd,
        workspaces,
        projectsAuthoritative: authoritative,
        ...(scratchRoot ? { scratchRoot } : {}),
      });
    }
    const contextRoute = get && path.match(/^\/api\/threads\/([a-zA-Z0-9_-]{1,128})\/context$/);
    if (contextRoute) {
      const id = contextRoute[1];
      if (!(await ensureAllowed(id))) fault(404, 'NOT_FOUND');
      await attach(id);
      return json(res, 200, { data: await b.contextUsage(id) });
    }
    if (post && path === '/api/threads') {
      if (device.threadIds) fault(403, 'THREAD_CREATE_FORBIDDEN');
      const creator = this.create || (typeof b.createThread === 'function' ? (d) => b.createThread(d) : null);
      if (!creator) fault(404, 'NOT_FOUND');
      const d = await readAction();
      return json(res, 201, await creator(d));
    }
    const mediaMatch = (get || head) && path.match(/^\/api\/media\/([a-zA-Z0-9_-]{8,64})$/);
    if (mediaMatch) {
      const entry = await b.getMedia?.(mediaMatch[1]);
      if (!entry || !allowed(entry.threadId)) fault(404, 'NOT_FOUND');
      if (entry.video) {
        const range = parseMediaRange(req.headers.range, entry.size);
        if (!range) {
          res.writeHead(416, {
            'Content-Range': `bytes */${entry.size}`,
            'Content-Length': '0',
            'Accept-Ranges': 'bytes',
          });
          return res.end();
        }
        const partial = range.partial;
        const headers = {
          'Content-Type': entry.mime,
          'Content-Length': String(range.end - range.start + 1),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, no-store',
        };
        if (partial) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${entry.size}`;
        if (url.searchParams.get('download') === '1') headers['Content-Disposition'] = attachmentDisposition(entry.path);
        res.writeHead(partial ? 206 : 200, headers);
        if (head) return res.end();
        const stream = createReadStream(entry.path, { start: range.start, end: range.end });
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        return stream.pipe(res);
      }
      res.writeHead(200, {
        'Content-Type': entry.mime,
        'Cache-Control': 'private, max-age=3600',
      });
      if (head) return res.end();
      return res.end(entry.buffer);
    }
    if (get && path === '/api/events') {
      const threadId = url.searchParams.get('threadId') || null;
      if (threadId) {
        if (!(await ensureAllowed(threadId))) fault(409, 'NOT_ATTACHED');
        await attach(threadId);
      }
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
      if (!(await ensureAllowed(id))) fault(404, 'NOT_FOUND');
      await attach(id);
      if (get && !act) return json(res, 200, await b.snapshot(id));
      if (get && act === 'approvals') return json(res, 200, { data: b.pendingApprovals(id) });
      if (get && act === 'feedback') return json(res, 200, { data: b.feedbackFor(id) });
      if (post && act) {
        const allowUpload = act === 'messages' || act === 'queue' || act === 'steer';
        const d = await readAction(allowUpload ? 12 * 1024 * 1024 : 98304);
        if (act === 'attach') return json(res, 200, await b.attachThread(id));
        if (act === 'fork') {
          if (b.readOnly || typeof b.forkThread !== 'function') fault(403, 'DESKTOP_ACTION_UNAVAILABLE');
          const result = await b.forkThread(id, d.lastTurnId ?? null);
          if (Array.isArray(device.threadIds) && result?.thread?.id && !device.threadIds.includes(result.thread.id)) {
            device.threadIds.push(result.thread.id);
            this.#saveDevices();
          }
          return json(res, 201, result);
        }
        if (act === 'settings') return json(res, 200, await b.updateSettings(id, d));
        if (act === 'feedback') {
          if (typeof b.setFeedback !== 'function') fault(503, 'FEEDBACK_UNAVAILABLE');
          return json(res, 200, b.setFeedback(id, d.itemId, d.rating));
        }
        if (act === 'messages') {
          debug('messages route', { id, textLength: d.text?.length, images: d.images?.length || 0 });
          return json(
            res,
            202,
            await b.sendMessage(id, d.text ?? '', {
              model: d.model,
              effort: d.effort,
              permission: d.permission,
              images: d.images,
            }),
          );
        }
        if (act === 'queue') {
          debug('queue route', { id, textLength: d.text?.length, images: d.images?.length || 0 });
          return json(res, 202, await b.enqueue(id, d.text ?? '', { images: d.images }));
        }
        if (act === 'steer') {
          debug('steer route', { id, expectedTurnId: d.expectedTurnId, textLength: d.text?.length });
          return json(res, 202, await b.steer(id, d.expectedTurnId, d.text ?? '', { images: d.images }));
        }
        if (act === 'interrupt') return json(res, 202, await b.interrupt(id, d.turnId));
      }
    }
    const approval = path.match(/^\/api\/approvals\/([a-zA-Z0-9_-]+)$/);
    if (post && approval) {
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
    const data = await body(req);
    this.sweep();
    const address = req.socket.remoteAddress;
    if (typeof data.ticket === 'string') {
      if (!/^[\w-]{43}$/.test(data.ticket)) fault(400, 'INVALID_TICKET');
      const digest = createHash('sha256').update(data.ticket).digest('hex');
      const t = this.tickets.get(digest);
      if (!t || t.expiry <= now) {
        this.#failedAttempt(address);
        fault(401, 'PAIR_EXPIRED');
      }
      return this.#issueDevice(t, req, res);
    }
    if (typeof data.code === 'string') {
      if (!/^\d{6}$/.test(data.code)) fault(400, 'INVALID_CODE');
      const codeDigest = createHash('sha256').update(data.code).digest('hex');
      const t = [...this.tickets.values()].find((item) => equal(item.codeDigest, codeDigest));
      if (!t) {
        this.#failedAttempt(address);
        // A wrong guess counts against every live code; five mistakes void it.
        for (const active of [...this.tickets.values()])
          if (active.codeExpiry > now && ++active.attempts >= CODE_ATTEMPTS) this.tickets.delete(active.digest);
        fault(401, 'WRONG_CODE');
      }
      if (t.codeExpiry <= now) {
        this.#failedAttempt(address);
        fault(401, 'PAIR_EXPIRED');
      }
      return this.#issueDevice(t, req, res);
    }
    fault(400, 'INVALID_TICKET');
  }
  #isAllowed(device, id) {
    if (!id || !this.bridge) return false;
    const inThreads = this.bridge.threads?.has?.(id) === true;
    const inScope = this.bridge.scope?.has?.(id) === true;
    const inDevice = !device?.threadIds || device.threadIds.includes(id);
    return (inThreads || inScope) && inDevice;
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
    for (const { threadId, res, device, expiry } of this.streams) {
      if (event.type !== 'connection.disconnected') {
        if (threadId ? event.threadId !== threadId : !this.#isAllowed(device, event.threadId)) continue;
      }
      if (expiry <= Date.now() || res.writableLength > 512 * 1024) {
        res.destroy();
        continue;
      }
      res.write(wire);
      if (event.type === 'connection.disconnected') res.end();
    }
  }
}
