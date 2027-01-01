import { EventEmitter } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { approvalMethods } from './app-server-client.mjs';

const fault = (code, status = 409) => Object.assign(new Error(code), { code, status });
const debug = (...args) => process.env.CODEX_LAN_DEBUG && process.stderr.write('[bridge] ' + args.map((v) => typeof v === 'string' ? v : JSON.stringify(v)).join(' ') + '\n');

const defaultScratchRoot = () => process.env.CODEX_LAN_SCRATCH_DIR || join(homedir(), 'Documents', 'Codex');
const normalizeDirKey = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
function isPathInside(candidate, root) {
  const c = normalizeDirKey(candidate).toLowerCase();
  const r = normalizeDirKey(root).toLowerCase();
  return Boolean(c && r && (c === r || c.startsWith(r + '/')));
}
function slugifyScratchHint(hint) {
  const tokens = String(hint || '')
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  if (!tokens?.length) return 'new-chat';
  const slug = tokens.join('-').slice(0, 48).replace(/-+$/, '');
  return slug || 'new-chat';
}
function localDateStamp(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function createScratchDir(root, hint) {
  const dayDir = join(root, localDateStamp());
  mkdirSync(dayDir, { recursive: true });
  const base = slugifyScratchHint(hint);
  for (let i = 1; i <= 999; i++) {
    const candidate = join(dayDir, i === 1 ? base : `${base}-${i}`);
    try {
      mkdirSync(candidate, { recursive: false });
      return candidate;
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
  }
  const fallback = join(dayDir, `${base}-${randomBytes(4).toString('hex')}`);
  mkdirSync(fallback, { recursive: true });
  return fallback;
}

const VIDEO_MEDIA_MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.ogv': 'video/ogg',
};
const MEDIA_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  ...VIDEO_MEDIA_MIME_BY_EXT,
};
const UPLOAD_EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};
const VALID_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const MAX_UPLOAD_IMAGES = 4;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_LOCAL_MEDIA_BYTES = 32 * 1024 * 1024;
const MAX_MEDIA_ENTRIES = 500;
const MAX_EXTRACTED_CACHE = 12;
const FEEDBACK_RATINGS = new Set(['up', 'down']);
const THREAD_TITLE_MAX_CHARS = 36;
const THREAD_TITLE_PROMPT_MAX_BYTES = 960;
const THREAD_TITLE_TIMEOUT_MS = 30_000;
const THREAD_TITLE_MAX_RESPONSE_BYTES = 8 * 1024;
const THREAD_TITLE_SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      minLength: 1,
      maxLength: THREAD_TITLE_MAX_CHARS,
    },
  },
  required: ['title'],
  additionalProperties: false,
};
const THREAD_TITLE_INSTRUCTIONS =
  `Generate a concise, single-line task title of at most ${THREAD_TITLE_MAX_CHARS} characters ` +
  'and under five words where possible. Start with an imperative verb. Capitalize only the ' +
  "first word unless the user's language, proper nouns, acronyms, or code terms require " +
  "otherwise. Preserve ticket references exactly. Write in the user's language. " +
  'Do not use quotes, markdown, or trailing punctuation. Do not answer the request.';
const TITLE_THREAD_CONFIG = {
  'features.apps': false,
  'features.code_mode': false,
  'features.code_mode_only': false,
  'features.context_management': false,
  'features.current_time_reminder': false,
  'features.deferred_executor': false,
  'features.enable_fanout': false,
  'features.goals': false,
  'features.hooks': false,
  'features.image_generation': false,
  'features.memories': false,
  'features.multi_agent': false,
  'features.multi_agent_v2': false,
  'features.plugins': false,
  'features.request_permissions_tool': false,
  'features.shell_snapshot': false,
  'features.shell_tool': false,
  'features.standalone_web_search': false,
  'features.token_budget': false,
  'features.tool_suggest': false,
  'features.unified_exec': false,
  'features.view_image': false,
  'cloud.skills.enabled': false,
  'skills.include_instructions': false,
  'tools.experimental_request_user_input.enabled': false,
  'tools.update_plan.enabled': false,
  web_search: 'disabled',
};
const DATA_IMAGE_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;
const IMAGE_TAG_PATH_RE = /<image\b[^>]*\bpath="([^"]+)"/i;

export function buildThreadTitlePrompt(userMessage) {
  const trimmed = String(userMessage ?? '').trim();
  if (!trimmed) return '';
  const prefix = `${THREAD_TITLE_INSTRUCTIONS}\n\nUser prompt:\n`;
  const remainingBytes = Math.max(0, THREAD_TITLE_PROMPT_MAX_BYTES - Buffer.byteLength(prefix, 'utf8'));
  let usedBytes = 0;
  let excerpt = '';
  for (const ch of trimmed) {
    const size = Buffer.byteLength(ch, 'utf8');
    if (usedBytes + size > remainingBytes) break;
    excerpt += ch;
    usedBytes += size;
  }
  return `${prefix}${excerpt}`;
}

export function parseGeneratedThreadTitle(response) {
  if (typeof response !== 'string') return null;
  let candidate = response.trim();
  if (!candidate) return null;
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(candidate);
  if (fenced) candidate = fenced[1].trim();
  if (!candidate.startsWith('{')) return null;
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.title !== 'string') {
    return null;
  }
  const normalized = parsed.title
    .trim()
    .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[.?!。？！]+$/g, '')
    .trim();
  if (!normalized) return null;
  return Array.from(normalized).slice(0, THREAD_TITLE_MAX_CHARS).join('');
}

function parseDataImage(dataUrl, maxBytes = MAX_IMAGE_BYTES) {
  if (typeof dataUrl !== 'string') return null;
  const match = DATA_IMAGE_RE.exec(dataUrl.trim());
  if (!match) return null;
  let mime = match[1].toLowerCase();
  if (mime === 'image/jpg') mime = 'image/jpeg';
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length || buffer.length > maxBytes) return null;
  return { mime, buffer };
}

function derivePermission(approvalPolicy, sandbox) {
  const s = typeof sandbox === 'string' ? sandbox : sandbox?.type;
  if (s === 'dangerFullAccess' || s === 'danger-full-access' || approvalPolicy === 'never')
    return 'full-access';
  if (s === 'readOnly' || s === 'read-only' || approvalPolicy === 'untrusted')
    return 'read-only';
  return 'auto';
}

function resolvePermission(permission) {
  if (permission == null || permission === '' || permission === 'default') return {};
  if (permission === 'read-only') {
    return {
      approvalPolicy: 'untrusted',
      sandboxMode: 'read-only',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    };
  }
  if (permission === 'auto') {
    return {
      approvalPolicy: 'on-request',
      sandboxMode: 'workspace-write',
      sandboxPolicy: {
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      },
    };
  }
  if (permission === 'full-access') {
    return {
      approvalPolicy: 'never',
      sandboxMode: 'danger-full-access',
      sandboxPolicy: { type: 'dangerFullAccess' },
    };
  }
  throw fault('INVALID_PERMISSION', 400);
}

function buildInput(text, images, uploadDir) {
  const hasText = typeof text === 'string' && text.trim().length > 0;
  if (typeof text === 'string' && text.length > 20000) throw fault('INVALID_MESSAGE', 400);
  const rawImages = Array.isArray(images) ? images : [];
  if (rawImages.length > MAX_UPLOAD_IMAGES) throw fault('TOO_MANY_IMAGES', 400);
  if (!hasText && !rawImages.length) throw fault('INVALID_MESSAGE', 400);

  const items = [];
  for (const img of rawImages) {
    const parsed = parseDataImage(typeof img === 'string' ? img : img?.dataUrl);
    if (!parsed) throw fault('INVALID_IMAGE', 400);
    if (uploadDir) {
      const ext = UPLOAD_EXT_BY_MIME[parsed.mime] || '.png';
      mkdirSync(uploadDir, { recursive: true, mode: 0o700 });
      const filePath = join(uploadDir, `${randomUUID()}${ext}`);
      writeFileSync(filePath, parsed.buffer, { mode: 0o600 });
      items.push({ type: 'localImage', path: filePath });
    } else {
      items.push({
        type: 'image',
        url: `data:${parsed.mime};base64,${parsed.buffer.toString('base64')}`,
      });
    }
  }
  if (hasText) items.push({ type: 'text', text, text_elements: [] });
  return items;
}

async function readLatestContextUsageFromRollout(file) {
  if (!file) return null;
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return null;
  }
  const start = Math.max(0, stat.size - 256 * 1024);
  let text = '';
  try {
    for await (const chunk of createReadStream(file, { encoding: 'utf8', start })) text += chunk;
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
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

const summary = ({ id, name, preview, status, cwd, model, reasoningEffort, updatedAt, recencyAt }) => ({
  id,
  name,
  preview: preview?.slice(0, 160),
  status,
  ...(cwd ? { cwd } : {}),
  ...(model ? { model } : {}),
  ...(reasoningEffort ? { reasoningEffort } : {}),
  ...(updatedAt !== undefined ? { updatedAt } : {}),
  ...(recencyAt !== undefined ? { recencyAt } : {}),
});

const itemBasename = (p) => {
  if (!p) return '';
  const parts = String(p).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts.at(-1) || String(p);
};

const MARKDOWN_MEDIA_RE = /!?\[([^\]\n]*)\]\(([^)\s]+)\)/g;

function localMediaPath(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return null;
  if (/^file:\/\//i.test(value)) {
    let path = value.replace(/^file:\/\//i, '').replace(/[?#].*$/, '');
    try {
      path = decodeURIComponent(path);
    } catch {}
    return isAbsolute(path) ? path : null;
  }
  let path = value.replace(/[?#].*$/, '');
  try {
    path = decodeURIComponent(path);
  } catch {}
  return isAbsolute(path) ? path : null;
}

function collectInlineMedia(text, registerMedia) {
  if (!registerMedia || typeof text !== 'string' || !text.includes('](')) return null;
  let map = null;
  // Links inside fenced code are examples, not previewable conversation media.
  const body = text.replace(/```[\s\S]*?(?:```|$)/g, '');
  const re = new RegExp(MARKDOWN_MEDIA_RE.source, 'g');
  let m;
  while ((m = re.exec(body)) !== null) {
    const isEmbeddedMedia = m[0].startsWith('!');
    const rawUrl = m[2];
    const fsPath = localMediaPath(rawUrl);
    if (!fsPath) continue;
    const extension = extname(fsPath).toLowerCase();
    if (!MEDIA_MIME_BY_EXT[extension]) continue;
    // Ordinary links are previews only for videos; images keep their existing
    // embedded Markdown syntax so document links are not turned into thumbnails.
    if (!isEmbeddedMedia && !VIDEO_MEDIA_MIME_BY_EXT[extension]) continue;
    const mediaId = registerMedia({ path: fsPath, label: itemBasename(fsPath) });
    if (!mediaId) continue;
    if (!map) map = {};
    map[rawUrl] = '/api/media/' + mediaId;
  }
  return map;
}

// The public event schema never contains raw server requests or account metadata.
export function itemView(i, registerMedia = null) {
  if (!i?.id) return;
  const base = {
    id: i.id,
    type: i.type,
    status: i.status,
    ...(typeof i.startedAtMs === 'number' ? { startedAtMs: i.startedAtMs } : {}),
    ...(typeof i.completedAtMs === 'number' ? { completedAtMs: i.completedAtMs } : {}),
  };
  switch (i.type) {
    case 'agentMessage': {
      const inlineMedia = collectInlineMedia(i.text, registerMedia);
      return {
        ...base,
        text: i.text,
        ...(i.phase ? { phase: i.phase } : {}),
        ...(inlineMedia ? { inlineMedia } : {}),
      };
    }
    case 'plan': {
      const inlineMedia = collectInlineMedia(i.text, registerMedia);
      return { ...base, text: i.text, ...(inlineMedia ? { inlineMedia } : {}) };
    }
    case 'userMessage': {
      const content = Array.isArray(i.content) ? i.content : [];
      const attachments = [];
      for (const c of content) {
        if (!c || c.type === 'text') continue;
        if (c.type === 'localImage') {
          const label = itemBasename(c.path) || '图片';
          const mediaId = registerMedia && c.path ? registerMedia({ path: c.path, label }) : null;
          attachments.push({
            type: 'image',
            label,
            ...(mediaId ? { url: '/api/media/' + mediaId } : {}),
          });
        } else if (c.type === 'image') {
          const label = '图片';
          let url = null;
          if (typeof c.url === 'string') {
            if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(c.url)) {
              const mediaId = registerMedia ? registerMedia({ dataUrl: c.url, label }) : null;
              url = mediaId ? '/api/media/' + mediaId : c.url;
            } else if (/^https?:\/\//i.test(c.url)) {
              url = c.url;
            }
          }
          attachments.push({ type: 'image', label, ...(url ? { url } : {}) });
        } else if (c.type === 'skill')
          attachments.push({ type: 'skill', label: c.name || itemBasename(c.path) || 'Skill' });
        else if (c.type === 'mention')
          attachments.push({ type: 'mention', label: c.name || itemBasename(c.path) || '文件' });
        else if (c.type === 'audio' || c.type === 'localAudio')
          attachments.push({ type: 'audio', label: itemBasename(c.path) || '音频' });
      }
      return {
        ...base,
        text: content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n'),
        ...(attachments.length ? { attachments } : {}),
      };
    }
    case 'reasoning':
      return {
        ...base,
        summary: Array.isArray(i.summary) ? i.summary.filter((s) => typeof s === 'string') : [],
        content: Array.isArray(i.content) ? i.content.filter((s) => typeof s === 'string') : [],
      };
    case 'commandExecution': {
      const actions = Array.isArray(i.commandActions)
        ? i.commandActions
            .filter((a) => a && typeof a.type === 'string')
            .map((a) => {
              if (a.type === 'read') return { type: 'read', name: a.name || itemBasename(a.path), path: a.path };
              if (a.type === 'listFiles') return { type: 'listFiles', path: a.path || '' };
              if (a.type === 'search') return { type: 'search', query: a.query || '', path: a.path || '' };
              return { type: 'unknown', command: a.command || '' };
            })
        : [];
      return {
        ...base,
        command: i.command,
        ...(i.cwd ? { cwd: i.cwd } : {}),
        exitCode: i.exitCode,
        ...(typeof i.durationMs === 'number' ? { durationMs: i.durationMs } : {}),
        ...(actions.length ? { actions } : {}),
        output: i.aggregatedOutput?.slice(-16000),
      };
    }
    case 'fileChange':
      return {
        ...base,
        changes: i.changes?.map(({ path, diff, kind }) => ({
          path,
          diff,
          kind: kind?.type,
          movePath: kind?.movePath,
        })),
      };
    case 'mcpToolCall': {
      const error =
        typeof i.error === 'string'
          ? i.error
          : typeof i.error?.message === 'string'
            ? i.error.message
            : undefined;
      return {
        ...base,
        ...(i.server ? { server: i.server } : {}),
        tool: i.tool,
        ...(typeof i.durationMs === 'number' ? { durationMs: i.durationMs } : {}),
        ...(error ? { error } : {}),
      };
    }
    case 'dynamicToolCall':
      return {
        ...base,
        ...(i.namespace ? { namespace: i.namespace } : {}),
        tool: i.tool,
        ...(typeof i.success === 'boolean' ? { success: i.success } : {}),
        ...(typeof i.durationMs === 'number' ? { durationMs: i.durationMs } : {}),
      };
    case 'webSearch': {
      const a = i.action && typeof i.action === 'object' ? i.action : null;
      return {
        ...base,
        query: i.query || '',
        ...(a
          ? {
              action: {
                type: a.type,
                ...(a.query ? { query: a.query } : {}),
                ...(a.url ? { url: a.url } : {}),
                ...(a.pattern ? { pattern: a.pattern } : {}),
              },
            }
          : {}),
      };
    }
    case 'collabAgentToolCall':
      return {
        ...base,
        tool: i.tool,
        ...(i.prompt ? { prompt: String(i.prompt).slice(0, 400) } : {}),
        ...(i.model ? { model: i.model } : {}),
      };
    case 'subAgentActivity':
      return {
        ...base,
        kind: i.kind,
        ...(i.agentPath ? { agentPath: i.agentPath } : {}),
      };
    case 'imageView': {
      const mediaId = registerMedia && i.path ? registerMedia({ path: i.path, label: itemBasename(i.path) }) : null;
      return { ...base, path: i.path, ...(mediaId ? { url: '/api/media/' + mediaId } : {}) };
    }
    case 'contextCompaction':
      return base;
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      return { ...base, ...(i.review ? { review: i.review } : {}) };
  }
}

function choices(method, p, file) {
  const command = method === 'item/commandExecution/requestApproval';
  const patch = method === 'item/fileChange/requestApproval';
  if (!p.itemId || !p.turnId || (!command && !patch) || (command && p.kind !== 'command')) return [];
  const full = command
    ? p.command &&
      p.cwd &&
      !p.networkApprovalContext &&
      !p.additionalPermissions &&
      (!p.environmentId || p.environmentId === 'local')
    : !p.grantRoot &&
      file?.changes?.length &&
      file.changes.every(
        (c) => c.path && c.diff && !c.movePath && ['add', 'update', 'delete'].includes(c.kind),
      );
  const allowed = p.availableDecisions ?? ['decline', 'accept'];
  return ['decline', 'cancel', 'accept'].filter(
    (d) => Array.isArray(allowed) && allowed.includes(d) && (d === 'decline' || full),
  );
}

export class CodexBridge extends EventEmitter {
  constructor(
    client,
    {
      threadIds,
      uploadDir = null,
      defaultCwd = null,
      scratchRoot = null,
      feedbackFile = null,
      autoTitleTimeoutMs = THREAD_TITLE_TIMEOUT_MS,
    } = {},
  ) {
    super();
    this.client = client;
    this.uploadDir = uploadDir || null;
    this.defaultCwd = defaultCwd || null;
    this.scratchRoot = scratchRoot || defaultScratchRoot();
    this.feedbackFile = feedbackFile || null;
    this.autoTitleTimeoutMs = autoTitleTimeoutMs;
    this.scope = new Set(threadIds);
    this.threads = new Set();
    this.joining = new Map();
    this.requests = new Map();
    this.files = new Map();
    this.media = new Map();
    this.mediaIndex = new Map();
    this.mediaCache = new Map();
    this.rolloutScans = new Map();
    this.threadPaths = new Map();
    this.threadSettings = new Map();
    this.pendingAutoTitles = new Map();
    this.activeAutoTitles = new Map();
    this.feedback = new Map();
    this.#loadFeedback();
    this.sequence = 0;
    client.on('notification', (m) => this.#receive(m));
    client.on('serverRequest', (m) => this.#receive(m));
    client.on('hostAnswer', ({ id, threadId }) => {
      if (this.requests.get(id)?.card.threadId === threadId) this.#remove(id, 'expired');
      const job = this.joining.get(threadId);
      if (job) job.early = job.early.filter((m) => m.id !== id);
    });
    client.on('disconnected', () => {
      for (const controller of this.activeAutoTitles.values()) controller.abort();
      this.activeAutoTitles.clear();
      this.pendingAutoTitles.clear();
      this.threads.clear();
      this.joining.clear();
      this.requests.clear();
      this.files.clear();
      this.media.clear();
      this.mediaIndex.clear();
      this.mediaCache.clear();
      this.rolloutScans.clear();
      this.threadPaths.clear();
      this.threadSettings.clear();
      this.#publish('connection.disconnected', {});
    });
    client.on('ready', () => this.#publish('connection.ready', {}));
  }

  #registerMedia(threadId, spec) {
    if (!threadId || !spec) return null;
    let key = '';
    if (spec.path) {
      const ext = extname(String(spec.path)).toLowerCase();
      if (!MEDIA_MIME_BY_EXT[ext]) return null;
      key = threadId + '\0path:' + spec.path;
    } else if (spec.dataUrl) {
      const head = spec.dataUrl.slice(0, 96);
      key = threadId + '\0data:' + spec.dataUrl.length + ':' + head;
    } else {
      return null;
    }
    const existing = this.mediaIndex.get(key);
    if (existing && this.media.has(existing)) return existing;
    const id = randomBytes(12).toString('base64url');
    this.media.set(id, { id, key, threadId, ...spec });
    this.mediaIndex.set(key, id);
    while (this.media.size > MAX_MEDIA_ENTRIES) {
      const oldest = this.media.keys().next().value;
      const old = this.media.get(oldest);
      this.media.delete(oldest);
      if (old?.key) this.mediaIndex.delete(old.key);
    }
    return id;
  }

  #cacheMedia(mediaId, value) {
    this.mediaCache.delete(mediaId);
    this.mediaCache.set(mediaId, value);
    while (this.mediaCache.size > MAX_EXTRACTED_CACHE) {
      const oldest = this.mediaCache.keys().next().value;
      this.mediaCache.delete(oldest);
    }
  }

  async #extractFromRollout(threadId, targetPath) {
    const rolloutPath = this.threadPaths.get(threadId);
    if (!rolloutPath || !targetPath) return null;
    // Coalesce concurrent requests for missing temp images within the same rollout.
    let job = this.rolloutScans.get(rolloutPath);
    if (!job) {
      job = (async () => {
        const wantedByPath = new Map();
        const wantedByBase = new Map();
        for (const [id, m] of this.media) {
          if (m.threadId !== threadId || !m.path || this.mediaCache.has(id)) continue;
          wantedByPath.set(m.path, id);
          const base = itemBasename(m.path);
          if (base && !wantedByBase.has(base)) wantedByBase.set(base, id);
        }
        if (!wantedByPath.size) return;
        let rl;
        try {
          const stream = createReadStream(rolloutPath, { encoding: 'utf8' });
          rl = createInterface({ input: stream, crlfDelay: Infinity });
          for await (const line of rl) {
            if (!line.includes('input_image')) continue;
            let record;
            try {
              record = JSON.parse(line);
            } catch {
              continue;
            }
            const content = record?.payload?.content;
            if (!Array.isArray(content)) continue;
            let currentPath = null;
            for (const part of content) {
              if (!part || typeof part !== 'object') continue;
              if (part.type === 'input_text' && typeof part.text === 'string') {
                const match = IMAGE_TAG_PATH_RE.exec(part.text);
                if (match) currentPath = match[1];
                else if (part.text.includes('</image>')) currentPath = null;
              } else if (part.type === 'input_image' && typeof part.image_url === 'string' && currentPath) {
                const matchedId =
                  wantedByPath.get(currentPath) || wantedByBase.get(itemBasename(currentPath));
                if (matchedId) {
                  const parsed = parseDataImage(part.image_url, MAX_LOCAL_MEDIA_BYTES);
                  if (parsed) {
                    this.#cacheMedia(matchedId, {
                      threadId,
                      mime: parsed.mime,
                      buffer: parsed.buffer,
                    });
                  }
                  wantedByPath.delete(currentPath);
                  wantedByBase.delete(itemBasename(currentPath));
                }
                currentPath = null;
              }
            }
            if (!wantedByPath.size) break;
          }
        } catch {
          // Rollout unreadable or missing: leave uncached so caller returns 404.
        } finally {
          rl?.close();
        }
      })().finally(() => {
        if (this.rolloutScans.get(rolloutPath) === job) this.rolloutScans.delete(rolloutPath);
      });
      this.rolloutScans.set(rolloutPath, job);
    }
    await job;
    const targetId = this.mediaIndex.get(threadId + '\0path:' + targetPath);
    return targetId ? this.mediaCache.get(targetId) ?? null : null;
  }

  async getMedia(mediaId) {
    const entry = this.media.get(mediaId);
    if (!entry) return null;
    const cached = this.mediaCache.get(mediaId);
    if (cached) return cached;
    if (entry.path) {
      const ext = extname(String(entry.path)).toLowerCase();
      const mime = MEDIA_MIME_BY_EXT[ext];
      if (!mime) return null;
      if (VIDEO_MEDIA_MIME_BY_EXT[ext]) {
        try {
          const st = statSync(entry.path);
          if (st.isFile() && st.size > 0) {
            return { threadId: entry.threadId, mime, video: true, path: entry.path, size: st.size };
          }
        } catch {}
        return null;
      }
      try {
        const st = statSync(entry.path);
        if (st.isFile() && st.size <= MAX_LOCAL_MEDIA_BYTES) {
          return { threadId: entry.threadId, mime, buffer: readFileSync(entry.path) };
        }
      } catch {
        // Desktop clipboard temp files under /var/folders/.../T/ are cleaned up
        // by macOS over time; fall back to the embedded input_image in the
        // thread rollout path reported by App Server.
      }
      return this.#extractFromRollout(entry.threadId, entry.path);
    }
    if (entry.dataUrl) {
      const parsed = parseDataImage(entry.dataUrl, MAX_LOCAL_MEDIA_BYTES);
      if (!parsed) return null;
      return { threadId: entry.threadId, mime: parsed.mime, buffer: parsed.buffer };
    }
    return null;
  }

  async listModels() {
    const [modelsRes, configRes] = await Promise.all([
      this.client.request('model/list', { limit: 50 }).catch(() => null),
      this.client.request('config/read', {}).catch(() => null),
    ]);
    const list = (modelsRes?.data ?? [])
      .filter((m) => m && !m.hidden && typeof m.model === 'string')
      .map((m) => ({
        model: m.model,
        displayName: m.displayName || m.model,
        description: m.description || '',
        isDefault: !!m.isDefault,
        defaultReasoningEffort: m.defaultReasoningEffort || null,
        supportedReasoningEfforts: Array.isArray(m.supportedReasoningEfforts)
          ? m.supportedReasoningEfforts
              .map((e) => (typeof e === 'string' ? e : e?.reasoningEffort))
              .filter(Boolean)
          : [],
        supportsImages: !Array.isArray(m.inputModalities) || m.inputModalities.includes('image'),
      }));
    const cfg = configRes?.config ?? {};
    const fallbackDefault = list.find((m) => m.isDefault) || list[0] || null;
    return {
      models: list,
      defaultModel: cfg.model || fallbackDefault?.model || null,
      defaultEffort: cfg.model_reasoning_effort || fallbackDefault?.defaultReasoningEffort || null,
      defaultPermission: derivePermission(cfg.approval_policy, cfg.sandbox_mode),
      defaultApprovalPolicy: cfg.approval_policy || null,
      defaultSandboxMode: cfg.sandbox_mode || null,
    };
  }

  async listWorkspaces() {
    const paths = [];
    const seen = new Set();
    const add = (p, name, projectId) => {
      if (typeof p !== 'string') return;
      const trimmed = p.trim();
      if (!trimmed || !isAbsolute(trimmed)) return;
      const key = trimmed.replace(/[\\/]+$/, '') || trimmed;
      if (key === '/' || isPathInside(key, this.scratchRoot) || seen.has(key)) return;
      seen.add(key);
      paths.push({
        path: key,
        name: name || itemBasename(key) || key,
        ...(projectId ? { projectId } : {}),
      });
    };
    const projRes = await this.client.request('project/list', { limit: 50 }).catch(() => null);
    const authoritative = Array.isArray(projRes?.data);
    if (authoritative) {
      for (const proj of projRes.data) {
        for (const root of proj?.roots ?? []) {
          if (typeof root?.path === 'string') add(root.path, proj.name || undefined, proj.id || undefined);
        }
      }
    }
    if (!authoritative && this.defaultCwd) add(this.defaultCwd);
    return { workspaces: paths, authoritative };
  }

  async createThread({ cwd, title, prompt, model, effort, permission } = {}) {
    const noWorkspace = cwd === null || cwd === '';
    let targetCwd = null;
    if (noWorkspace) {
      const hint = (typeof title === 'string' && title.trim()) || (typeof prompt === 'string' && prompt.trim()) || '';
      try {
        targetCwd = createScratchDir(this.scratchRoot, hint);
      } catch {
        targetCwd = createScratchDir(join(homedir(), '.codex', 'scratch'), hint);
      }
    } else if (cwd !== undefined) {
      if (typeof cwd !== 'string' || !isAbsolute(cwd.trim())) throw fault('INVALID_CWD', 400);
      const cleaned = cwd.trim();
      let st;
      try {
        st = statSync(cleaned);
      } catch {
        throw fault('INVALID_CWD', 400);
      }
      if (!st.isDirectory()) throw fault('INVALID_CWD', 400);
      targetCwd = cleaned;
    } else if (this.defaultCwd) {
      targetCwd = this.defaultCwd;
    }
    let cleanTitle = '';
    if (title !== undefined && title !== null && title !== '') {
      if (typeof title !== 'string' || title.length > 120) throw fault('INVALID_TITLE', 400);
      cleanTitle = title.trim();
    }
    const params = { ephemeral: false };
    if (targetCwd) params.cwd = targetCwd;
    const settingsPatch = {};
    if (model !== undefined && model !== null && model !== '') {
      if (typeof model !== 'string' || model.length > 120) throw fault('INVALID_MODEL', 400);
      params.model = model;
      settingsPatch.model = model;
    }
    if (effort !== undefined && effort !== null && effort !== '') {
      if (typeof effort !== 'string' || !VALID_EFFORTS.has(effort)) throw fault('INVALID_EFFORT', 400);
      settingsPatch.effort = effort;
    }
    const perm = resolvePermission(permission);
    if (perm.approvalPolicy) {
      params.approvalPolicy = perm.approvalPolicy;
      if (perm.sandboxMode) params.sandbox = perm.sandboxMode;
      settingsPatch.permission = permission === 'default' ? 'auto' : permission;
    }
    const res = await this.client.request('thread/start', params);
    const id = res?.thread?.id;
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw fault('THREAD_START_FAILED', 502);
    this.scope.add(id);
    this.threads.add(id);
    this.client.watch?.(id);
    if (cleanTitle) {
      await this.client.request('thread/name/set', { threadId: id, name: cleanTitle }).catch(() => {});
    }
    const recordedSettings = this.#recordThreadSettings(id, {
      ...(res && typeof res === 'object' ? res : {}),
      ...settingsPatch,
    });
    const rawThread = res.thread || {};
    const resolvedCwd = res.cwd || rawThread.cwd || targetCwd || null;
    if (!cleanTitle && !rawThread.name) {
      this.pendingAutoTitles.set(id, {
        cwd: resolvedCwd,
        noWorkspace,
        model: recordedSettings?.model || null,
      });
    }
    const created = {
      id,
      name: cleanTitle || rawThread.name || null,
      preview: rawThread.preview || '',
      status: rawThread.status || { type: 'idle' },
      ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
      ...(recordedSettings?.model ? { model: recordedSettings.model } : {}),
      ...(recordedSettings?.effort ? { reasoningEffort: recordedSettings.effort } : {}),
      updatedAt: rawThread.updatedAt ?? Math.floor(Date.now() / 1000),
      recencyAt: rawThread.recencyAt ?? Math.floor(Date.now() / 1000),
    };
    this.#publish('thread.attached', { threadId: id, status: created.status });
    return { thread: created, settings: recordedSettings };
  }

  async forkThread(threadId, lastTurnId = null) {
    this.#check(threadId);
    if (lastTurnId !== null && (typeof lastTurnId !== 'string' || !lastTurnId))
      throw fault('INVALID_TURN', 400);
    const source = await this.#read(threadId);
    const sourceStatus = typeof source.status === 'string' ? source.status : source.status?.type;
    if (sourceStatus === 'active' || sourceStatus === 'inProgress') throw fault('THREAD_BUSY', 409);
    const settings = this.threadSettings.get(threadId) || {};
    const params = {
      threadId,
      excludeTurns: true,
      ...(source.cwd || this.defaultCwd ? { cwd: source.cwd || this.defaultCwd } : {}),
      ...(settings.model ? { model: settings.model } : {}),
      ...(lastTurnId ? { lastTurnId } : {}),
    };
    const result = await this.client.request('thread/fork', params);
    const rawThread = result?.thread;
    const id = rawThread?.id;
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id) || id === threadId)
      throw fault('THREAD_FORK_FAILED', 502);

    this.scope.add(id);
    this.threads.add(id);
    this.client.watch?.(id);
    const sourceName = typeof source.name === 'string' ? source.name.trim() : '';
    const title = (sourceName ? `${sourceName}（分支）` : '新分支').slice(0, 120);
    await this.client.request('thread/name/set', { threadId: id, name: title }).catch(() => {});
    const recordedSettings = this.#recordThreadSettings(id, settings);
    const cwd = rawThread.cwd || source.cwd || this.defaultCwd;
    const created = {
      id,
      name: title,
      preview: rawThread.preview || source.preview || '',
      status: rawThread.status || { type: 'idle' },
      ...(cwd ? { cwd } : {}),
      ...(recordedSettings?.model ? { model: recordedSettings.model } : {}),
      ...(recordedSettings?.effort ? { reasoningEffort: recordedSettings.effort } : {}),
      updatedAt: rawThread.updatedAt ?? Math.floor(Date.now() / 1000),
      recencyAt: rawThread.recencyAt ?? Math.floor(Date.now() / 1000),
    };
    this.#publish('thread.attached', { threadId: id, status: created.status });
    return { thread: created, settings: recordedSettings };
  }

  #recordThreadSettings(threadId, raw = {}) {
    if (!threadId || !raw) return null;
    const prev = this.threadSettings.get(threadId) || {};
    const next = {
      model: raw.model ?? prev.model ?? null,
      effort: raw.effort ?? raw.reasoningEffort ?? prev.effort ?? null,
      permission:
        raw.permission ??
        (raw.approvalPolicy !== undefined || raw.sandboxPolicy !== undefined || raw.sandbox !== undefined
          ? derivePermission(raw.approvalPolicy, raw.sandboxPolicy ?? raw.sandbox)
          : prev.permission ?? null),
    };
    this.threadSettings.set(threadId, next);
    return next;
  }

  #loadFeedback() {
    if (!this.feedbackFile) return;
    try {
      const stored = JSON.parse(readFileSync(this.feedbackFile, 'utf8'));
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return;
      for (const [threadId, entries] of Object.entries(stored)) {
        if (!/^[\w-]{1,128}$/.test(threadId) || !entries || typeof entries !== 'object') continue;
        const threadFeedback = {};
        for (const [itemId, rating] of Object.entries(entries)) {
          if (/^[\w-]{1,256}$/.test(itemId) && FEEDBACK_RATINGS.has(rating)) threadFeedback[itemId] = rating;
        }
        if (Object.keys(threadFeedback).length) this.feedback.set(threadId, threadFeedback);
      }
    } catch {
      // A missing or partially written feedback file should not prevent startup.
    }
  }

  #saveFeedback() {
    if (!this.feedbackFile) return;
    const directory = dirname(this.feedbackFile);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = `${this.feedbackFile}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(Object.fromEntries(this.feedback)) + '\n', { mode: 0o600 });
    renameSync(temporary, this.feedbackFile);
  }

  feedbackFor(threadId) {
    this.#check(threadId);
    return { ...(this.feedback.get(threadId) || {}) };
  }

  setFeedback(threadId, itemId, rating) {
    this.#check(threadId);
    if (typeof itemId !== 'string' || !/^[\w-]{1,256}$/.test(itemId)) throw fault('INVALID_FEEDBACK_ITEM', 400);
    if (rating !== null && rating !== '' && !FEEDBACK_RATINGS.has(rating)) throw fault('INVALID_FEEDBACK_RATING', 400);
    const threadFeedback = { ...(this.feedback.get(threadId) || {}) };
    const next = rating === null || rating === '' ? '' : rating;
    if (next) threadFeedback[itemId] = next;
    else delete threadFeedback[itemId];
    if (Object.keys(threadFeedback).length) this.feedback.set(threadId, threadFeedback);
    else this.feedback.delete(threadId);
    this.#saveFeedback();
    this.#publish('message.feedback', { threadId, itemId, rating: next || null });
    return { threadId, itemId, rating: next || null };
  }

  async updateSettings(threadId, { model, effort, permission } = {}) {
    this.#check(threadId);
    const edits = [];
    const patch = {};
    if (model !== undefined && model !== null && model !== '') {
      if (typeof model !== 'string' || model.length > 120) throw fault('INVALID_MODEL', 400);
      patch.model = model;
      edits.push({ keyPath: 'model', value: model, mergeStrategy: 'replace' });
    }
    if (effort !== undefined && effort !== null && effort !== '') {
      if (typeof effort !== 'string' || !VALID_EFFORTS.has(effort)) throw fault('INVALID_EFFORT', 400);
      patch.effort = effort;
      edits.push({ keyPath: 'model_reasoning_effort', value: effort, mergeStrategy: 'replace' });
    }
    if (permission !== undefined && permission !== null && permission !== '') {
      const normalized = permission === 'default' ? 'auto' : permission;
      const perm = resolvePermission(normalized);
      patch.permission = normalized;
      if (perm.approvalPolicy) {
        edits.push({ keyPath: 'approval_policy', value: perm.approvalPolicy, mergeStrategy: 'replace' });
      }
      if (perm.sandboxMode) {
        edits.push({ keyPath: 'sandbox_mode', value: perm.sandboxMode, mergeStrategy: 'replace' });
      }
    }
    if (edits.length) {
      await this.client
        .request('config/batchWrite', { edits, reloadUserConfig: true })
        .catch(() => {});
    }
    const next = this.#recordThreadSettings(threadId, patch) || patch;
    this.#publish('thread.settings', { threadId, ...next });
    return next;
  }

  #publish(type, data) {
    debug('publish', type, data);
    const event = { seq: ++this.sequence, type, at: Date.now(), ...data };
    this.emit('event', event);
    this.emit(type, event);
  }

  async listLoadedThreads() {
    if (!this.scope.size) return [];
    const ids = new Set();
    let cursor;
    do {
      const page = await this.client.request('thread/loaded/list', { limit: 100, cursor });
      for (const id of page.data) if (this.scope.has(id)) ids.add(id);
      cursor = page.nextCursor;
    } while (cursor && ids.size !== this.scope.size);
    return [...ids];
  }

  async #read(threadId) {
    const { thread } = await this.client.request('thread/read', { threadId, includeTurns: false });
    if (thread.id !== threadId) throw fault('THREAD_MISMATCH');
    if (typeof thread.path === 'string' && thread.path) this.threadPaths.set(thread.id, thread.path);
    return summary(thread);
  }

  async contextUsage(threadId) {
    this.#check(threadId);
    let rolloutPath = this.threadPaths.get(threadId);
    if (!rolloutPath) {
      await this.#read(threadId);
      rolloutPath = this.threadPaths.get(threadId);
    }
    return readLatestContextUsageFromRollout(rolloutPath);
  }

  async listThreads() {
    return Promise.all((await this.listLoadedThreads()).map((id) => this.#read(id)));
  }

  #check(id) {
    if (!this.threads.has(id)) throw fault('NOT_ATTACHED');
  }

  async attachThread(threadId) {
    if (!this.scope.has(threadId)) throw fault('THREAD_NOT_LOADED', 404);
    if (this.threads.has(threadId)) return this.#read(threadId);
    if (this.joining.has(threadId)) return this.joining.get(threadId).promise;
    // App Server can replay pending requests before the resume response.
    const job = { early: [] };
    this.joining.set(threadId, job);
    job.promise = this.#join(threadId, job).finally(() => {
      if (this.joining.get(threadId) === job) {
        this.joining.delete(threadId);
        if (!this.threads.has(threadId)) this.client.unwatch?.(threadId);
      }
    });
    return job.promise;
  }

  async #join(threadId, job) {
    let thread;
    if (this.client.hostSubscription) {
      // The host owns the stdio subscription. Watch first so events emitted
      // while a historical (not yet loaded) desktop thread is resumed are not
      // lost. Threads already loaded by the desktop are joined read-only.
      job.resuming = true;
      this.client.watch(threadId);
      const loaded = (await this.listLoadedThreads()).includes(threadId);
      if (loaded) {
        const before = await this.#read(threadId);
        if (!['active', 'idle'].includes(before.status.type)) throw fault('THREAD_UNAVAILABLE');
        thread = before;
      } else {
        const resumed = await this.client.request('thread/resume', { threadId, excludeTurns: true });
        thread = resumed.thread;
        this.#recordThreadSettings(threadId, resumed);
      }
    } else {
      if (!(await this.listLoadedThreads()).includes(threadId)) throw fault('THREAD_NOT_LOADED', 404);
      const before = await this.#read(threadId);
      if (!['active', 'idle'].includes(before.status.type)) throw fault('THREAD_UNAVAILABLE');
      job.resuming = true;
      const resumed = await this.client.request('thread/resume', { threadId, excludeTurns: true });
      thread = resumed.thread;
      this.#recordThreadSettings(threadId, resumed);
    }
    if (thread?.id !== threadId || this.joining.get(threadId) !== job) throw fault('THREAD_MISMATCH');
    this.threads.add(threadId);
    this.#publish('thread.attached', { threadId, status: thread.status });
    for (const message of job.early) this.#receive(message);
    return summary(thread);
  }

  async snapshot(threadId) {
    this.#check(threadId);
    const [thread, turnsRes, configRes] = await Promise.all([
      this.#read(threadId),
      this.client.request('thread/turns/list', {
        threadId,
        limit: 20,
        sortDirection: 'desc',
        itemsView: 'full',
        deferImages: true,
      }),
      this.client.request('config/read', {}).catch(() => null),
    ]);
    const cfg = configRes?.config ?? {};
    const saved = this.threadSettings.get(threadId);
    const settings = {
      model: saved?.model || thread.model || cfg.model || null,
      effort: saved?.effort || thread.reasoningEffort || cfg.model_reasoning_effort || null,
      permission: saved?.permission || derivePermission(cfg.approval_policy, cfg.sandbox_mode),
    };
    const register = (spec) => this.#registerMedia(threadId, spec);
    return {
      thread,
      settings,
      turns: (turnsRes?.data ?? []).reverse().map((t) => ({
        id: t.id,
        status: t.status,
        ...(t.error
          ? { error: typeof t.error === 'string' ? t.error : t.error.message || '执行失败' }
          : {}),
        items: (t.items || []).map((it) => itemView(it, register)).filter(Boolean),
      })),
      approvals: this.pendingApprovals(threadId),
      feedback: this.feedbackFor(threadId),
    };
  }

  async sendMessage(threadId, text, options = {}) {
    debug('sendMessage.enter', threadId, text);
    this.#check(threadId);
    debug('sendMessage.attached', threadId);
    const params = {
      threadId,
      input: buildInput(text, options.images, this.uploadDir),
    };
    const settingsPatch = {};
    if (options.model !== undefined && options.model !== null && options.model !== '') {
      if (typeof options.model !== 'string' || options.model.length > 120) throw fault('INVALID_MODEL', 400);
      params.model = options.model;
      settingsPatch.model = options.model;
    }
    if (options.effort !== undefined && options.effort !== null && options.effort !== '') {
      if (typeof options.effort !== 'string' || !VALID_EFFORTS.has(options.effort))
        throw fault('INVALID_EFFORT', 400);
      params.effort = options.effort;
      settingsPatch.effort = options.effort;
    }
    const perm = resolvePermission(options.permission);
    if (perm.approvalPolicy) {
      params.approvalPolicy = perm.approvalPolicy;
      params.sandboxPolicy = perm.sandboxPolicy;
      settingsPatch.permission = options.permission === 'default' ? 'auto' : options.permission;
    }
    if (Object.keys(settingsPatch).length) this.#recordThreadSettings(threadId, settingsPatch);
    const { turn } = await this.client.request('turn/start', params);
    if (this.pendingAutoTitles.has(threadId) && typeof text === 'string' && text.trim()) {
      const meta = this.pendingAutoTitles.get(threadId);
      this.pendingAutoTitles.delete(threadId);
      this.#startAutoThreadTitle(threadId, text, {
        cwd: meta?.noWorkspace ? meta?.cwd || null : meta?.cwd || this.defaultCwd || null,
        model: options.model || meta?.model || this.threadSettings.get(threadId)?.model || null,
      });
    }
    return { turnId: turn.id };
  }

  #cancelAutoThreadTitle(threadId) {
    const controller = this.activeAutoTitles.get(threadId);
    if (!controller) return;
    this.activeAutoTitles.delete(threadId);
    controller.abort();
  }

  #startAutoThreadTitle(threadId, userText, { cwd = null, model = null } = {}) {
    const prompt = buildThreadTitlePrompt(userText);
    if (!prompt) return;
    this.#cancelAutoThreadTitle(threadId);
    const controller = new AbortController();
    this.activeAutoTitles.set(threadId, controller);
    void this.#generateThreadTitle(threadId, prompt, { cwd, model }, controller).catch((err) => {
      debug('autoTitle.error', threadId, err?.message || String(err));
    });
  }

  async #generateThreadTitle(threadId, prompt, { cwd = null, model = null }, controller) {
    const { signal } = controller;
    let tempThreadId = null;
    let tempTurnId = null;
    let turnFinished = false;
    let timer = null;
    let onNotification = null;
    let onAbort = null;
    try {
      if (signal.aborted || !this.threads.has(threadId)) return;
      const configRes = await this.client.request('config/read', {}, { timeoutMs: 5000 }).catch(() => null);
      if (signal.aborted || !this.threads.has(threadId)) return;
      const cfg = configRes?.config ?? {};
      const disabledMcp = {};
      if (cfg.mcp_servers && typeof cfg.mcp_servers === 'object' && !Array.isArray(cfg.mcp_servers)) {
        for (const name of Object.keys(cfg.mcp_servers)) {
          disabledMcp[name] = { enabled: false };
        }
      }
      const chosenModel = model || (typeof cfg.model === 'string' && cfg.model) || null;
      const baseParams = {
        ephemeral: true,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        threadSource: 'thread_title',
        ...(cwd ? { cwd } : {}),
        ...(chosenModel ? { model: chosenModel } : {}),
      };
      const fullConfig = { ...TITLE_THREAD_CONFIG, mcp_servers: disabledMcp };
      let started;
      try {
        started = await this.client.request(
          'thread/start',
          { ...baseParams, config: fullConfig },
          { timeoutMs: 12000 },
        );
      } catch {
        if (signal.aborted || !this.threads.has(threadId)) return;
        started = await this.client.request(
          'thread/start',
          {
            ephemeral: true,
            approvalPolicy: 'never',
            sandbox: 'read-only',
            ...(cwd ? { cwd } : {}),
            ...(chosenModel ? { model: chosenModel } : {}),
          },
          { timeoutMs: 12000 },
        );
      }
      tempThreadId = started?.thread?.id || null;
      if (!tempThreadId || signal.aborted || !this.threads.has(threadId)) return;

      const responsePromise = new Promise((resolve, reject) => {
        let finalText = null;
        let streamedText = '';
        let settled = false;
        const finish = (err, value) => {
          if (settled) return;
          settled = true;
          if (err) reject(err);
          else resolve(value);
        };
        timer = setTimeout(() => finish(new Error('AUTO_TITLE_TIMEOUT')), this.autoTitleTimeoutMs);
        timer.unref?.();
        onAbort = () => finish(new Error('AUTO_TITLE_ABORTED'));
        signal.addEventListener('abort', onAbort, { once: true });
        onNotification = (m) => {
          const p = m?.params;
          if (!p || p.threadId !== tempThreadId) return;
          if (tempTurnId && p.turnId && p.turnId !== tempTurnId) return;
          if (m.method === 'item/agentMessage/delta' && typeof p.delta === 'string') {
            if (Buffer.byteLength(streamedText, 'utf8') + Buffer.byteLength(p.delta, 'utf8') <= THREAD_TITLE_MAX_RESPONSE_BYTES) {
              streamedText += p.delta;
            }
          } else if (m.method === 'item/completed' && p.item?.type === 'agentMessage') {
            const text = typeof p.item.text === 'string' ? p.item.text : '';
            if (Buffer.byteLength(text, 'utf8') > THREAD_TITLE_MAX_RESPONSE_BYTES) {
              finish(new Error('AUTO_TITLE_TOO_LARGE'));
              return;
            }
            finalText = text;
          } else if (m.method === 'turn/completed') {
            if (tempTurnId && p.turn?.id && p.turn.id !== tempTurnId) return;
            turnFinished = true;
            if (p.turn?.status && p.turn.status !== 'completed') {
              finish(new Error(`AUTO_TITLE_TURN_${p.turn.status}`));
              return;
            }
            finish(null, finalText ?? streamedText);
          }
        };
        this.client.on('notification', onNotification);
      });
      responsePromise.catch(() => {});

      this.client.watch?.(tempThreadId);
      const turnRes = await this.client.request(
        'turn/start',
        {
          threadId: tempThreadId,
          input: [{ type: 'text', text: prompt, text_elements: [] }],
          outputSchema: THREAD_TITLE_SCHEMA,
          effort: 'low',
        },
        { timeoutMs: 12000 },
      );
      tempTurnId = turnRes?.turn?.id || null;
      const rawResponse = await responsePromise;
      const title = parseGeneratedThreadTitle(rawResponse);
      if (!title || signal.aborted || !this.threads.has(threadId)) return;

      const current = await this.#read(threadId).catch(() => null);
      if (signal.aborted || !this.threads.has(threadId)) return;
      if (typeof current?.name === 'string' && current.name.trim()) return;

      await this.client.request('thread/name/set', { threadId, name: title }, { timeoutMs: 8000 });
      if (signal.aborted || !this.threads.has(threadId)) return;
      this.#publish('thread.name', { threadId, name: title });
    } finally {
      if (timer) clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
      if (onNotification) this.client.off('notification', onNotification);
      if (tempThreadId) {
        this.client.unwatch?.(tempThreadId);
        if (!turnFinished && tempTurnId) {
          void this.client
            .request('turn/interrupt', { threadId: tempThreadId, turnId: tempTurnId }, { timeoutMs: 5000 })
            .catch(() => {});
        }
        void this.client
          .request('thread/unsubscribe', { threadId: tempThreadId }, { timeoutMs: 5000 })
          .catch(() => {});
      }
      if (this.activeAutoTitles.get(threadId) === controller) {
        this.activeAutoTitles.delete(threadId);
      }
    }
  }

  async enqueue(threadId, text, options = {}) {
    this.#check(threadId);
    const result = await this.client.request('thread/queue/add', {
      threadId,
      clientUserMessageId: randomUUID(),
      input: buildInput(text, options.images, this.uploadDir),
    });
    if (!result.queuedSubmission) throw fault('QUEUE_UNCONFIRMED');
    return { queued: true };
  }

  async steer(threadId, expectedTurnId, text, options = {}) {
    this.#check(threadId);
    if (typeof expectedTurnId !== 'string' || !expectedTurnId) throw fault('INVALID_TURN', 400);
    const result = await this.client.request('turn/steer', {
      threadId,
      expectedTurnId,
      input: buildInput(text, options.images, this.uploadDir),
    });
    return { turnId: result.turnId };
  }

  async interrupt(threadId, turnId) {
    this.#check(threadId);
    if (typeof turnId !== 'string' || !turnId) throw fault('INVALID_TURN', 400);
    await this.client.request('turn/interrupt', { threadId, turnId });
    return { turnId };
  }

  pendingApprovals(threadId) {
    this.#check(threadId);
    return [...this.requests.values()].filter((r) => r.card.threadId === threadId).map((r) => r.card);
  }

  decideApproval(requestId, decision) {
    const entry = [...this.requests.values()].find((r) => r.card.requestId === requestId);
    if (!entry || entry.card.sent) throw fault('APPROVAL_NOT_PENDING');
    const { card, id } = entry;
    this.#check(card.threadId);
    if (!card.decisions.includes(decision)) throw fault('INVALID_DECISION', 400);
    // Reserve synchronously. Keep the mapping until the original server resolves it.
    card.sent = true;
    this.client.respond(id, { decision });
    this.#publish('approval.sent', { requestId, threadId: card.threadId, decision });
    return { requestId, sent: true };
  }

  #remove(id, reason) {
    const { card } = this.requests.get(id);
    this.requests.delete(id);
    this.#publish('approval.' + reason, { threadId: card.threadId, requestId: card.requestId });
  }

  #clear(threadId, turnId) {
    for (const [id, { card }] of this.requests)
      if (card.threadId === threadId && (!turnId || card.turnId === turnId)) this.#remove(id, 'expired');
    for (const [key, f] of this.files)
      if (f.threadId === threadId && (!turnId || f.turnId === turnId)) this.files.delete(key);
  }

  #receive(m) {
    debug('receive', m.method, m.id ?? 'notification');
    const p = m.params ?? {},
      { threadId, turnId, itemId } = p;
    if (!threadId) return;
    if (!this.threads.has(threadId)) {
      const job = this.joining.get(threadId);
      if (job?.resuming) job.early.push(m);
      return;
    }
    const base = { threadId, turnId, itemId };
    const key = JSON.stringify([threadId, turnId, itemId ?? p.item?.id]);
    if (m.id != null) {
      if (!approvalMethods.has(m.method) || this.requests.has(m.id)) return;
      const file = this.files.get(key)?.file;
      const card = {
        ...base,
        requestId: randomUUID(),
        method: m.method,
        createdAt: Date.now(),
        command: p.command,
        reason: p.reason,
        cwd: p.cwd,
        changes: file?.changes,
        decisions: choices(m.method, p, file),
        sent: false,
      };
      this.requests.set(m.id, { id: m.id, card });
      this.#publish('approval.pending', { ...card });
      return;
    }
    switch (m.method) {
      case 'serverRequest/resolved':
        if (this.requests.get(p.requestId)?.card.threadId === threadId)
          this.#remove(p.requestId, 'resolved');
        break;
      case 'thread/closed':
        this.pendingAutoTitles.delete(threadId);
        this.#cancelAutoThreadTitle(threadId);
        this.#clear(threadId);
        this.threads.delete(threadId);
        this.client.unwatch?.(threadId);
        this.#publish('thread.closed', { threadId });
        break;
      case 'thread/name/updated': {
        const nextName = typeof p.threadName === 'string' ? p.threadName.trim() : '';
        if (nextName) {
          this.pendingAutoTitles.delete(threadId);
          this.#cancelAutoThreadTitle(threadId);
        }
        this.#publish('thread.name', { threadId, name: nextName || null });
        break;
      }
      case 'thread/status/changed':
        if (p.status.type === 'idle' || p.status.type === 'notLoaded') this.#clear(threadId);
        this.#publish('thread.status', { threadId, status: p.status });
        break;
      case 'thread/settings/updated': {
        const next = this.#recordThreadSettings(threadId, p.threadSettings || {});
        if (next) this.#publish('thread.settings', { threadId, ...next });
        break;
      }
      case 'turn/started':
      case 'turn/completed':
        if (m.method === 'turn/completed') this.#clear(threadId, p.turn.id);
        this.#publish(m.method.replace('/', '.'), {
          threadId,
          turnId: p.turn.id,
          status: p.turn.status,
          ...(p.turn?.error
            ? {
                error:
                  typeof p.turn.error === 'string'
                    ? p.turn.error
                    : p.turn.error.message || '执行失败',
              }
            : {}),
        });
        break;
      case 'turn/plan/updated':
        this.#publish('turn.plan', {
          threadId,
          turnId,
          explanation: typeof p.explanation === 'string' ? p.explanation : null,
          plan: Array.isArray(p.plan)
            ? p.plan
                .filter((s) => s && typeof s.step === 'string')
                .map((s) => ({ step: s.step, status: s.status || 'pending' }))
            : [],
        });
        break;
      case 'item/agentMessage/delta':
      case 'item/commandExecution/outputDelta':
        this.#publish(m.method.includes('agentMessage') ? 'message.delta' : 'command.delta', {
          ...base,
          text: p.delta,
        });
        break;
      case 'item/plan/delta':
        this.#publish('plan.delta', { ...base, text: p.delta });
        break;
      case 'item/reasoning/summaryTextDelta':
        this.#publish('reasoning.summaryDelta', {
          ...base,
          text: p.delta,
          summaryIndex: typeof p.summaryIndex === 'number' ? p.summaryIndex : 0,
        });
        break;
      case 'item/reasoning/textDelta':
        this.#publish('reasoning.delta', {
          ...base,
          text: p.delta,
          contentIndex: typeof p.contentIndex === 'number' ? p.contentIndex : 0,
        });
        break;
      case 'item/started':
      case 'item/completed': {
        const item = itemView(p.item, (spec) => this.#registerMedia(threadId, spec));
        if (!item) break;
        if (m.method === 'item/completed') {
          this.files.delete(key);
          for (const [id, { card }] of this.requests)
            if (card.threadId === threadId && card.turnId === turnId && card.itemId === item.id)
              this.#remove(id, 'expired');
        } else if (item.type === 'fileChange') this.files.set(key, { threadId, turnId, file: item });
        this.#publish(m.method.replace('/', '.'), { threadId, turnId, item });
      }
    }
  }
}
