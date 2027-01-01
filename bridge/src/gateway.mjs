import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTLS } from 'node:https';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
const debug = (...args) => process.env.CODEX_LAN_DEBUG && process.stderr.write('[gateway] ' + args.map((v) => typeof v === 'string' ? v : JSON.stringify(v)).join(' ') + '\n');

const assets = new Map([
  ['/', 'index.html'],
  ['/app.js', 'app.js'],
  ['/app.css', 'app.css'],
]);
const secret = () => randomBytes(32).toString('base64url');
function equal(expected, actual) {
  if (!expected || typeof actual !== 'string') return false;
  const a = Buffer.from(expected),
    b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}
function fail(status, code) {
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
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail(415, 'JSON_REQUIRED');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) fail(413, 'TOO_LARGE');
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    fail(400, 'INVALID_JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'INVALID_JSON');
  return data;
}

export class MobileGateway {
  constructor(bridge, { host = '127.0.0.1', port = 0, token, tls } = {}) {
    if (!isIPv4(host) || !/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))
      throw Error('Use 127.0.0.1 or a specific private IPv4 address');
    if (host !== '127.0.0.1' && (!tls?.key || !tls.cert)) throw Error('LAN access requires TLS');
    if (token != null && !/^[\w-]{32,128}$/.test(token)) throw Error('Invalid API token');
    this.host = host;
    this.port = port;
    this.bridge = bridge;
    this.token = token;
    this.tls = tls;
    this.cookie = tls ? '__Host-codexLAN' : 'codexLAN';
    this.streams = new Set();
    this.onEvent = (e) => this.broadcast(e);
  }
  async listen() {
    const serve = (req, res) =>
      this.handle(req, res).catch((e) => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        json(res, e.status ?? 502, { error: e.status ? e.code : 'UPSTREAM_FAILURE' });
      });
    this.server = this.tls ? createTLS(this.tls, serve) : createServer(serve);
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });
    this.port = this.server.address().port;
    this.origin = new URL((this.tls ? 'https' : 'http') + '://' + this.host + ':' + this.port).origin;
    this.bridge.on('event', this.onEvent);
    this.timer = setInterval(() => {
      for (const s of this.streams) {
        if (s.expiry <= Date.now()) s.res.end();
        else s.res.write(': heartbeat\n\n');
      }
    }, 15000);
    return { host: this.host, port: this.port, origin: this.origin };
  }
  pairingLink() {
    this.ticket = { value: secret(), expiry: Date.now() + 120000 };
    return this.origin + '/#pair=' + this.ticket.value;
  }
  async close() {
    this.bridge.off('event', this.onEvent);
    clearInterval(this.timer);
    for (const s of this.streams) s.res.end();
    this.streams.clear();
    this.ticket = this.session = null;
    if (!this.server) return;
    const stopped = new Promise((resolve) => this.server.close(resolve));
    this.server.closeAllConnections();
    await stopped;
  }
  async handle(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
    );
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (
      req.headers.host !== new URL(this.origin).host ||
      (req.headers.origin && req.headers.origin !== this.origin)
    )
      fail(403, 'UNTRUSTED_ORIGIN');
    const url = new URL(req.url, this.origin);
    const path = url.pathname,
      get = req.method === 'GET',
      post = req.method === 'POST';
    if (get && assets.has(path)) {
      const type = path === '/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css';
      res.setHeader('Content-Type', type + '; charset=utf-8');
      return res.end(readFileSync(new URL('../public/' + assets.get(path), import.meta.url)));
    }
    if (post && path === '/api/pair') {
      const { ticket } = await body(req);
      if (!this.ticket || this.ticket.expiry <= Date.now() || !equal(this.ticket.value, ticket))
        fail(401, 'PAIR_EXPIRED');
      this.ticket = null;
      this.session = { value: secret(), expiry: Date.now() + 8 * 3600000 };
      for (const s of this.streams) if (s.expiry !== Infinity) s.res.end();
      res.setHeader(
        'Set-Cookie',
        this.cookie +
          '=' +
          this.session.value +
          '; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800' +
          (this.tls ? '; Secure' : ''),
      );
      return json(res, 200, { ok: true });
    }
    const admin = this.token && equal('Bearer ' + this.token, req.headers.authorization);
    const session = this.session;
    const cookie = req.headers.cookie?.split(/;\s*/).find((v) => v.startsWith(this.cookie + '='));
    if (
      !admin &&
      (!this.session ||
        Date.now() >= this.session.expiry ||
        !equal(this.cookie + '=' + this.session.value, cookie))
    )
      fail(401, 'UNAUTHORIZED');
    if (post && !admin && req.headers.origin !== this.origin) fail(403, 'ORIGIN_REQUIRED');
    const readAction = async (maxBytes = 98304) => {
      const data = await body(req, maxBytes);
      // Another browser may have paired while this request was uploading.
      if (!admin && (session !== this.session || Date.now() >= session.expiry))
        fail(401, 'UNAUTHORIZED');
      return data;
    };
    const b = this.bridge;
    if (get && path === '/api/health')
      return json(res, 200, { connected: b.client.initialized, readOnly: !!b.readOnly });
    if (!b.client.initialized) fail(503, 'DISCONNECTED');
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
    if (get && path === '/api/threads') {
      const pendingByThread = new Map();
      for (const entry of b.requests?.values?.() ?? []) {
        const tid = entry.card?.threadId;
        if (tid) pendingByThread.set(tid, (pendingByThread.get(tid) ?? 0) + 1);
      }
      return json(res, 200, {
        data: (await b.listThreads()).map((t) => {
          const pendingApprovals = pendingByThread.get(t.id) ?? 0;
          return pendingApprovals ? { ...t, pendingApprovals } : t;
        }),
      });
    }
    if (b.snapshotOnly) {
      const match = path.match(/^\/api\/threads\/([\w-]{1,128})(\/queue)?$/);
      if (match && get && !match[2]) return json(res, 200, await b.snapshot(match[1]));
      if (match && post && match[2] && !b.readOnly)
        return json(res, 202, await b.enqueue(match[1], (await readAction()).text));
      fail(403, 'DESKTOP_ACTION_UNAVAILABLE');
    }
    if (get && path === '/api/models') {
      return json(res, 200, b.listModels ? await b.listModels() : { models: [] });
    }
    if (get && path === '/api/workspaces') {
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
        for (const t of (await b.listThreads().catch(() => [])) || []) pushWs(t.cwd);
        for (const w of listedWs) pushWs(w.path, w.name, w.projectId);
      }
      const defaultCwd =
        (b.defaultCwd && (!authoritative || seen.has(b.defaultCwd.trim().replace(/[\\/]+$/, '')))
          ? b.defaultCwd
          : null) ||
        workspaces[0]?.path ||
        null;
      return json(res, 200, {
        canCreate: !b.snapshotOnly && !b.readOnly && typeof b.createThread === 'function',
        defaultCwd,
        workspaces,
        projectsAuthoritative: authoritative,
        ...(scratchRoot ? { scratchRoot } : {}),
      });
    }
    if (get && path.match(/^\/api\/threads\/[a-zA-Z0-9_-]{1,128}\/context$/)) {
      const id = path.split('/')[3];
      return json(res, 200, { data: await b.contextUsage(id) });
    }
    if (post && path === '/api/threads') {
      if (b.readOnly || typeof b.createThread !== 'function') fail(403, 'DESKTOP_ACTION_UNAVAILABLE');
      const d = await readAction();
      return json(res, 201, await b.createThread(d));
    }
    const mediaMatch = get && path.match(/^\/api\/media\/([a-zA-Z0-9_-]{8,64})$/);
    if (mediaMatch) {
      const entry = await b.getMedia?.(mediaMatch[1]);
      if (!entry || !b.threads.has(entry.threadId)) fail(404, 'NOT_FOUND');
      res.writeHead(200, {
        'Content-Type': entry.mime,
        'Cache-Control': 'private, max-age=3600',
      });
      return res.end(entry.buffer);
    }
    if (get && path === '/api/events') {
      debug('sse subscribe', url.searchParams.get('threadId'));
      const threadId = url.searchParams.get('threadId') || null;
      if (threadId && !b.threads.has(threadId)) fail(409, 'NOT_ATTACHED');
      if (this.streams.size >= 16) fail(429, 'TOO_MANY_STREAMS');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'X-Accel-Buffering': 'no',
      });
      const stream = { threadId, res, expiry: admin ? Infinity : this.session.expiry };
      this.streams.add(stream);
      res.on('close', () => this.streams.delete(stream));
      debug('sse ready', threadId);
      res.write('retry: 2000\nevent: ready\ndata: ' + JSON.stringify({ seq: b.sequence }) + '\n\n');
      return;
    }
    const route = path.match(/^\/api\/threads\/([a-zA-Z0-9_-]{1,128})(?:\/([a-z]+))?$/);
    if (route) {
      const [, id, act] = route;
      if (get && !act) return json(res, 200, await b.snapshot(id));
      if (get && act === 'approvals') return json(res, 200, { data: b.pendingApprovals(id) });
      if (get && act === 'feedback') return json(res, 200, { data: b.feedbackFor(id) });
      if (post) {
        const allowUpload = act === 'messages' || act === 'queue' || act === 'steer';
        const d = await readAction(allowUpload ? 12 * 1024 * 1024 : 98304);
        if (act === 'attach') return json(res, 200, await b.attachThread(id));
        if (act === 'fork') {
          if (b.readOnly || typeof b.forkThread !== 'function') fail(403, 'DESKTOP_ACTION_UNAVAILABLE');
          return json(res, 201, await b.forkThread(id, d.lastTurnId ?? null));
        }
        if (act === 'settings') return json(res, 200, await b.updateSettings(id, d));
        if (act === 'feedback') {
          if (typeof b.setFeedback !== 'function') fail(503, 'FEEDBACK_UNAVAILABLE');
          return json(res, 200, b.setFeedback(id, d.itemId, d.rating));
        }
        if (act === 'messages') {
          debug('messages route', { id, textLength: d.text?.length });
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
          debug('queue route', { id, textLength: d.text?.length });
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
      return json(res, 202, b.decideApproval(approval[1], d.decision));
    }
    fail(404, 'NOT_FOUND');
  }
  broadcast(event) {
    debug('sse broadcast', event.type, event.threadId, this.streams.size);
    const wire = 'id: ' + event.seq + '\nevent: bridge\ndata: ' + JSON.stringify(event) + '\n\n';
    for (const { threadId, res, expiry } of this.streams) {
      if (threadId && event.threadId !== threadId && event.type !== 'connection.disconnected') continue;
      if (expiry <= Date.now() || res.writableLength > 512 * 1024) {
        res.destroy();
        continue;
      }
      res.write(wire);
      if (event.type === 'connection.disconnected') res.end();
    }
  }
}
