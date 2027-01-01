const $ = (id) => document.getElementById(id);
const THEME_KEY = 'codex_lan_theme';
const COLLAPSED_GROUPS_KEY = 'codex_lan_collapsed_groups';
const EXPANDED_GROUPS_KEY = 'codex_lan_expanded_groups';
const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_UPLOAD_IMAGES = 4;
const MAX_VISIBLE_THREADS = 5;

const PERMISSION_MODES = [
  {
    id: 'read-only',
    short: '只读',
    title: '只读审查',
    desc: '仅允许读取分析，修改文件与执行命令需审批',
    cls: 'is-readonly',
  },
  {
    id: 'auto',
    short: '自动',
    title: '工作区自动',
    desc: '允许在当前工作区读写文件，高风险命令仍需审批',
    cls: '',
  },
  {
    id: 'full-access',
    short: '完全访问',
    title: '完全访问',
    desc: '无需审批直接执行命令与写入，请谨慎开启',
    badge: '高权限',
    cls: 'is-full',
  },
];

const EFFORT_META = {
  none: { label: '关闭', hint: '不启用扩展思考，响应最快' },
  minimal: { label: '极低', hint: '极速轻量推理' },
  low: { label: '低', hint: '更快响应，适合简单改动' },
  medium: { label: '中', hint: '均衡速度与推理深度' },
  high: { label: '高', hint: '深度推理，适合复杂编码' },
  xhigh: { label: '超高', hint: '更深层分析与验证' },
  max: { label: '最大', hint: '极致思考，适合疑难任务' },
  ultra: { label: '极致', hint: '最高推理预算' },
  persistent: { label: '持续', hint: '长程持续深度思考' },
};
const effortLabel = (e) => EFFORT_META[e]?.label || e || '';
const effortHint = (e) => EFFORT_META[e]?.hint || '';

const labels = {
  active: '运行中',
  idle: '空闲',
  notLoaded: '历史会话',
  completed: '已完成',
  failed: '失败',
  interrupted: '已中断',
  declined: '已拒绝',
  inProgress: '进行中',
  accept: '允许一次',
  decline: '拒绝',
  cancel: '取消本轮',
  commandExecution: '执行命令',
  fileChange: '文件修改',
  mcpToolCall: '调用工具',
};
const label = (s) => labels[s] || s || '';

const create = (type, text = '', cls = '') => {
  const el = document.createElement(type);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
};

const svgChevron = (sm = false) => {
  const span = create('span', '', 'card-chevron' + (sm ? ' sm' : ''));
  const size = sm ? 11 : 13;
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: 'M6 3.5 10.5 8 6 12.5' }));
  span.append(svg);
  return span;
};

function svgIcon(name, size = 13) {
  const svg = svgEl('svg', { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true' });
  switch (name) {
    case 'copy':
      svg.append(
        svgEl('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.6 }),
        svgEl('path', { d: 'M10.5 5.5V3.9A1.4 1.4 0 0 0 9.1 2.5H3.9A1.4 1.4 0 0 0 2.5 3.9v5.2a1.4 1.4 0 0 0 1.4 1.4h1.6' }),
      );
      break;
    case 'terminal':
      svg.append(
        svgEl('path', { d: 'M2.5 4.2 6.2 8l-3.7 3.8' }),
        svgEl('path', { d: 'M8 11.8h5.5' }),
      );
      break;
    case 'file':
      svg.append(
        svgEl('path', { d: 'M4 2.2h5.2L12.8 5.8v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z' }),
        svgEl('path', { d: 'M9 2.2v3.8h3.8' }),
      );
      break;
    case 'folder':
      svg.append(
        svgEl('path', { d: 'M2.2 4.2a1.2 1.2 0 0 1 1.2-1.2h3l1.4 1.5h4.8a1.2 1.2 0 0 1 1.2 1.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.2z' }),
      );
      break;
    case 'search':
      svg.append(
        svgEl('circle', { cx: 7, cy: 7, r: 4.2 }),
        svgEl('path', { d: 'M10.2 10.2 13.6 13.6' }),
      );
      break;
    case 'thought':
      svg.append(
        svgEl('path', { d: 'M5.8 11.8h4.4M6.5 13.6h3M8 2.2a4.3 4.3 0 0 0-2.4 7.9c.5.4.8 1 .9 1.7h3c.1-.7.4-1.3.9-1.7A4.3 4.3 0 0 0 8 2.2z' }),
      );
      break;
    case 'edit':
      svg.append(
        svgEl('path', { d: 'M11.2 2.4 13.6 4.8 5.4 13H3v-2.4l8.2-8.2z' }),
      );
      break;
    case 'globe':
      svg.append(
        svgEl('circle', { cx: 8, cy: 8, r: 5.8 }),
        svgEl('path', { d: 'M2.4 8h11.2M8 2.2c1.7 1.7 2.4 3.7 2.4 5.8S9.7 12.1 8 13.8M8 2.2C6.3 3.9 5.6 5.9 5.6 8s.7 4.1 2.4 5.8' }),
      );
      break;
    case 'tool':
      svg.append(
        svgEl('path', { d: 'M10.3 3.1a3 3 0 0 0-3.7 3.7L3 10.4a1.4 1.4 0 1 0 2 2l3.6-3.6a3 3 0 0 0 3.7-3.7L10.7 6.7 9.3 5.3l1-2.2z' }),
      );
      break;
    case 'subagent':
      svg.append(
        svgEl('circle', { cx: 4.5, cy: 4.5, r: 1.8 }),
        svgEl('circle', { cx: 11.5, cy: 4.5, r: 1.8 }),
        svgEl('circle', { cx: 8, cy: 12, r: 1.8 }),
        svgEl('path', { d: 'M5.6 6 7.2 10.4M10.4 6 8.8 10.4' }),
      );
      break;
    case 'image':
      svg.append(
        svgEl('rect', { x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.8 }),
        svgEl('circle', { cx: 5.8, cy: 6.2, r: 1 }),
        svgEl('path', { d: 'M13.6 10.8 10.5 7.8 4.4 13' }),
      );
      break;
    case 'warn':
      svg.append(
        svgEl('path', { d: 'M7 3 2.2 12.2a1.1 1.1 0 0 0 1 1.6h9.6a1.1 1.1 0 0 0 1-1.6L9 3a1.1 1.1 0 0 0-2 0z' }),
        svgEl('path', { d: 'M8 6.4v3' }),
        svgEl('circle', { cx: 8, cy: 11.4, r: 0.55, fill: 'currentColor', stroke: 'none' }),
      );
      break;
    case 'plus':
      svg.append(svgEl('path', { d: 'M8 3.2v9.6M3.2 8h9.6' }));
      break;
    case 'thumb-up':
      svg.append(svgEl('path', { d: 'M5.4 7.1v6.4H3.1a.9.9 0 0 1-.9-.9V8a.9.9 0 0 1 .9-.9h2.3zM5.4 13.5h6.1c.8 0 1.3-.5 1.5-1.2l1-3.7c.2-.8-.4-1.5-1.2-1.5H9.7l.5-2.2c.2-.8-.2-1.6-.9-1.9l-.5-.2-2.2 4.3H5.4' }));
      break;
    case 'thumb-down':
      svg.append(svgEl('path', { d: 'M5.4 8.9v-6.4H3.1a.9.9 0 0 0-.9.9V8a.9.9 0 0 0 .9.9h2.3zM5.4 2.5h6.1c.8 0 1.3.5 1.5 1.2l1 3.7c.2.8-.4 1.5-1.2 1.5H9.7l.5 2.2c.2.8-.2 1.6-.9 1.9l-.5.2-2.2-4.3H5.4' }));
      break;
    case 'branch':
      svg.append(
        svgEl('circle', { cx: 4, cy: 4, r: 1.5 }),
        svgEl('circle', { cx: 12, cy: 12, r: 1.5 }),
        svgEl('path', { d: 'M4 5.5v2.1A4.4 4.4 0 0 0 8.4 12H10.5M8.4 12V8.4A4.4 4.4 0 0 1 12.8 4H12' }),
      );
      break;
    default:
      svg.append(
        svgEl('path', { d: 'M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6 8 2.2z' }),
      );
      break;
  }
  return svg;
}

const debug = (...args) => {
  if (localStorage.getItem('codex-debug') === '1') console.info('[phone]', ...args);
};
const notice = (msg) => {
  $('notice').hidden = !msg;
  $('notice-text').textContent = msg || '';
};
let toastTimer;
const showToast = (msg) => {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2000);
};
const basename = (p) => {
  if (!p) return '';
  const parts = String(p).replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts.at(-1) || p;
};
const normalizeSlashes = (p) => String(p || '').replace(/\\/g, '/');
function collapseDotSegments(p) {
  const norm = normalizeSlashes(p);
  const abs = norm.startsWith('/');
  const parts = [];
  for (const seg of norm.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop();
      else if (!abs) parts.push('..');
    } else {
      parts.push(seg);
    }
  }
  return (abs ? '/' : '') + parts.join('/');
}
function macPrivateAlias(p) {
  return p.replace(/^\/private(\/(?:var|tmp|etc)(?:\/|$))/, '$1');
}
function formatDisplayPath(filePath, workspaceCwd) {
  const raw = String(filePath || '').trim();
  if (!raw) return '';
  const normFile = collapseDotSegments(raw);
  const isAbs = normFile.startsWith('/') || /^[a-zA-Z]:\//.test(normFile);
  if (!isAbs) return normFile.replace(/^\.\//, '');

  const rawRoot = String(workspaceCwd || '').trim();
  if (!rawRoot) return raw;
  const normRoot = collapseDotSegments(rawRoot).replace(/\/+$/, '');
  if (!normRoot || normRoot === '/' || /^[a-zA-Z]:$/.test(normRoot)) return raw;

  const tryRelative = (fileStr, rootStr, caseInsensitive = false) => {
    const f = caseInsensitive ? fileStr.toLowerCase() : fileStr;
    const r = caseInsensitive ? rootStr.toLowerCase() : rootStr;
    if (f.startsWith(r + '/')) return fileStr.slice(rootStr.length + 1);
    return null;
  };

  const isWin = /^[a-zA-Z]:\//.test(normFile) && /^[a-zA-Z]:\//.test(normRoot);
  const direct = tryRelative(normFile, normRoot, isWin);
  if (direct) return direct;

  const aliasFile = macPrivateAlias(normFile);
  const aliasRoot = macPrivateAlias(normRoot);
  if (aliasFile !== normFile || aliasRoot !== normRoot) {
    const viaAlias = tryRelative(aliasFile, aliasRoot, false);
    if (viaAlias) return viaAlias;
  }

  return raw;
}
function splitDisplayPath(displayPath) {
  const text = String(displayPath || '');
  const idx = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
  if (idx < 0) return { dir: '', name: text };
  return { dir: text.slice(0, idx + 1), name: text.slice(idx + 1) };
}
function appendFormattedPath(container, displayPath) {
  const { dir, name } = splitDisplayPath(displayPath);
  if (dir) container.append(create('span', dir, 'file-path-dir'));
  if (name) container.append(create('span', name, 'file-path-name'));
}
function activeThreadCwd() {
  if (currentThreadCwd) return currentThreadCwd;
  const card = draftMode ? null : threadRecords.find((t) => t.id === threadId);
  return card?.cwd || '';
}
const dirnameHint = (p) => {
  if (!p) return '';
  const norm = String(p).replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  if (idx <= 0) return '';
  const parent = norm.slice(0, idx).replace(/^\/Users\/[^/]+(?=\/|$)/, '~');
  const parts = parent.split('/').filter(Boolean);
  if (parts.length <= 3) return parent;
  return '…/' + parts.slice(-2).join('/');
};
const timestampMs = (value) => {
  if (value === null || value === undefined || value === '') return 0;
  const numeric = Number(value);
  if (Number.isFinite(numeric)) return numeric > 1e12 ? numeric : numeric * 1000;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
};
const threadRecency = (thread) => timestampMs(thread?.recencyAt ?? thread?.updatedAt);
const compactRel = (value) => {
  const ms = timestampMs(value);
  if (!ms) return '';
  const diff = Math.max(0, Date.now() - ms);
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + 'm';
  if (diff < 86400000) return Math.floor(diff / 3600000) + 'h';
  return Math.floor(diff / 86400000) + 'd';
};
const quotaResetLabel = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  const ms = numeric > 1e12 ? numeric : numeric * 1000;
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ms);
};
const isPro100OrHigher = (plan) => {
  const normalized = String(plan || '').toLowerCase().replace(/[\s_-]/g, '');
  const match = normalized.match(/^pro(\d+)/);
  return Boolean(match && Number(match[1]) >= 100);
};
const quotaRemaining = (window) => {
  if (window?.usedPercent == null || window.usedPercent === '') return null;
  const used = Number(window.usedPercent);
  return Number.isFinite(used) ? Math.min(100, Math.max(0, Math.round(100 - used))) : null;
};
function quotaDetailRow(label, window, unlimited = false) {
  const row = create('div', '', 'quota-detail-row');
  const remaining = quotaRemaining(window);
  row.append(
    create('span', label, 'quota-detail-label'),
    create('strong', unlimited ? '无限制' : remaining == null ? '暂无数据' : `剩余 ${remaining}%`, 'quota-detail-value'),
    create('small', unlimited ? 'Pro100 及以上套餐' : quotaResetLabel(window?.resetsAtMs) ? `重置 ${quotaResetLabel(window.resetsAtMs)}` : '暂无重置时间', 'quota-detail-meta'),
  );
  return row;
}
function formatTokenCount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '';
  if (numeric >= 1000000) return `${(numeric / 1000000).toFixed(1)}M`;
  if (numeric >= 1000) return `${Math.round(numeric / 1000)}k`;
  return String(Math.round(numeric));
}
function renderContextUsage() {
  const wrap = $('context-usage-wrap');
  const button = $('context-usage-button');
  const ringLabel = $('context-usage-ring-label');
  const detailValue = $('context-usage-detail-value');
  const detailMeta = $('context-usage-detail-meta');
  if (!wrap || !button || !ringLabel || !detailValue || !detailMeta) return;
  const active = contextUsageVisible && !draftMode && !snapshotOnly && Boolean(contextUsage);
  wrap.hidden = !active;
  if (!active) {
    $('context-usage-popover').hidden = true;
    button.setAttribute('aria-expanded', 'false');
    return;
  }
  const percent = Number(contextUsage.usedPercent);
  const label = Number.isFinite(percent) ? `${percent}%` : '—';
  button.style.setProperty('--context-percent', `${Number.isFinite(percent) ? percent : 0}%`);
  ringLabel.textContent = label;
  detailValue.textContent = Number.isFinite(percent) ? `${percent}% 已用` : '暂无数据';
  detailMeta.textContent =
    contextUsage.usedTokens && contextUsage.contextWindow
      ? `已用 ${formatTokenCount(contextUsage.usedTokens)} 标记，共 ${formatTokenCount(contextUsage.contextWindow)}`
      : '';
  button.title = '上下文窗口用量 ' + (Number.isFinite(percent) ? `${percent}% 已用` : '暂无数据');
  button.setAttribute('aria-label', button.title);
}
async function loadContextUsage() {
  if (!contextUsageVisible || !threadId || draftMode || snapshotOnly || document.body.classList.contains('unpaired')) {
    contextUsage = null;
    renderContextUsage();
    return;
  }
  try {
    const result = await api(route() + '/context');
    contextUsage = result?.data || null;
    if (!contextUsage) contextUsage = (await api('/api/account'))?.context || null;
  } catch {
    try {
      contextUsage = (await api('/api/account'))?.context || null;
    } catch {
      contextUsage = null;
    }
  }
  renderContextUsage();
}
async function loadDesktopContextPreference() {
  try {
    const preferences = await api('/api/preferences');
    contextUsageVisible = preferences?.showContextWindowUsage !== false;
  } catch {
    contextUsageVisible = true;
  }
}
async function refreshContextUsage() {
  await loadDesktopContextPreference();
  await loadContextUsage();
}
function startContextUsageSync() {
  clearInterval(contextUsageTimer);
  void refreshContextUsage();
  contextUsageTimer = setInterval(() => void refreshContextUsage(), 3000);
}
const formatDuration = (ms) => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return ms < 100 ? '' : Math.round(ms) + 'ms';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return sec + 's';
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
};

async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
    if (btn) {
      btn.classList.add('copied');
      const isTextBtn = !btn.querySelector('svg') && btn.textContent;
      const prev = isTextBtn ? btn.textContent : '';
      if (isTextBtn) btn.textContent = '已复制';
      else showToast('已复制');
      setTimeout(() => {
        btn.classList.remove('copied');
        if (isTextBtn) btn.textContent = prev;
      }, 1400);
    } else {
      showToast('已复制');
    }
  } catch {
    showToast('当前环境不支持自动复制');
  }
}

function messageFeedback(itemId) {
  if (!threadId || !itemId) return '';
  return feedbackByThread.get(threadId)?.[itemId] || '';
}

function setMessageFeedbackSnapshot(id, feedback) {
  if (!id) return;
  const entries = feedback && typeof feedback === 'object' ? feedback : {};
  feedbackByThread.set(id, Object.fromEntries(
    Object.entries(entries).filter(([, rating]) => rating === 'up' || rating === 'down'),
  ));
}

async function setMessageFeedback(itemId, rating) {
  if (!threadId || !itemId) return '';
  const current = messageFeedback(itemId);
  const next = current === rating ? null : rating;
  const result = await api(route() + '/feedback', { itemId, rating: next });
  const saved = result?.rating === 'up' || result?.rating === 'down' ? result.rating : '';
  const entries = { ...(feedbackByThread.get(threadId) || {}) };
  if (saved) entries[itemId] = saved;
  else delete entries[itemId];
  feedbackByThread.set(threadId, entries);
  return saved;
}

function updateFeedbackButtons(actions, itemId, rating) {
  for (const button of actions.querySelectorAll('[data-feedback]')) {
    const active = button.dataset.feedback === rating;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

async function forkCurrentThread(button, lastTurnId) {
  if (!threadId || readOnly || snapshotOnly || button.disabled) return;
  button.disabled = true;
  try {
    const result = await api(route() + '/fork', { lastTurnId });
    const created = result?.thread;
    const nextId = created?.id;
    if (!nextId) throw Error('分支会话创建失败。');
    await reload({ silent: true });
    if (!threadRecords.some((record) => record.id === nextId)) {
      threadRecords = [created, ...threadRecords];
      renderSidebar();
    }
    await select(nextId);
    showToast('已创建分支会话');
  } catch (error) {
    notice(error.message || '创建分支会话失败，请稍后重试。');
  } finally {
    button.disabled = false;
  }
}

function applyTheme(mode) {
  const resolved =
    mode === 'light' || mode === 'dark'
      ? mode
      : window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
  document.documentElement.dataset.theme = resolved;
  const meta = $('meta-theme-color');
  if (meta) meta.setAttribute('content', resolved === 'light' ? '#ffffff' : '#131314');
}
function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  const next = current === 'light' ? 'dark' : 'light';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {}
  applyTheme(next);
}
applyTheme(localStorage.getItem(THEME_KEY) || 'auto');

function loadCollapsedGroups() {
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) || '[]');
    return new Set(Array.isArray(value) ? value.filter((name) => typeof name === 'string') : []);
  } catch {
    return new Set();
  }
}
function saveCollapsedGroups(groups) {
  try {
    localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...groups]));
  } catch {}
}
function loadExpandedGroups() {
  try {
    const value = JSON.parse(localStorage.getItem(EXPANDED_GROUPS_KEY) || '[]');
    return new Set(Array.isArray(value) ? value.filter((name) => typeof name === 'string') : []);
  } catch {
    return new Set();
  }
}
function saveExpandedGroups(groups) {
  try {
    localStorage.setItem(EXPANDED_GROUPS_KEY, JSON.stringify([...groups]));
  } catch {}
}

/* ---- App State ---- */
let snapshotOnly = false,
  readOnly = false,
  pollTimer,
  listTimer,
  queueNotice = '';
let source,
  threadRecords = [],
  sendMode = 'queue',
  sidebarFilter = 'all',
  sidebarSearch = '',
  collapsedGroups = loadCollapsedGroups(),
  expandedGroups = loadExpandedGroups(),
  threadId,
  currentThreadCwd = '',
  turnId,
  online = false,
  wasDisconnected = false,
  snapshotLoadedFor = null,
  loadingThread = false,
  busy = false,
  revision = 0,
  eventQueue = null,
  notify = false,
  latestStatus = '';

let cards = new Map(),
  turns = new Map(),
  turnOrder = [],
  feedbackByThread = new Map(),
  expandedKeys = new Set(),
  queuedMessages = [],
  optimisticUsers = [],
  activeWorkingFocus = '',
  renderFrame = null;

let modelCatalog = { models: [], defaultModel: null, defaultEffort: null, defaultPermission: 'auto' },
  modelsLoaded = false,
  selectedModel = '',
  selectedEffort = '',
  selectedPermission = 'auto',
  modelMenuTarget = null,
  pendingImages = [],
  imageSeq = 0;

let draftMode = false,
  canCreateThread = false,
  workspacesLoaded = false,
  workspacesCatalog = [],
  projectsAuthoritative = false,
  scratchRoot = '',
  defaultCwd = '',
  selectedWorkspaceCwd = undefined,
  workspaceSearch = '';
let quota = null,
  quotaLoading = false,
  quotaTimer = null;
let contextUsage = null,
  contextUsageTimer = null,
  contextUsageVisible = true;

const route = () => '/api/threads/' + encodeURIComponent(threadId);
const pairMessages = {
  PAIR_EXPIRED: '配对链接或配对码已失效，请在桌面端重新生成。',
  WRONG_CODE: '配对码不正确，请核对桌面端显示的数字。',
  INVALID_CODE: '请输入六位数字配对码。',
  TOO_MANY_ATTEMPTS: '尝试次数过多，请稍后再试。',
  TOO_MANY_DEVICES: '已配对设备数量达到上限，请先在桌面端撤销一台。',
};

async function pairRequest(payload) {
  const r = await fetch('/api/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (r.ok) return r.json();
  let code = '';
  try {
    code = (await r.json()).error || '';
  } catch {}
  throw Object.assign(Error(code || 'PAIR_FAILED'), { code: code || 'PAIR_FAILED' });
}

function showPairGate(message) {
  closeStream();
  closePopovers();
  clearInterval(contextUsageTimer);
  contextUsage = null;
  draftMode = false;
  canCreateThread = false;
  workspacesLoaded = false;
  projectsAuthoritative = false;
  scratchRoot = '';
  selectedWorkspaceCwd = undefined;
  document.body.classList.add('unpaired');
  $('pair-gate').hidden = false;
  $('status').textContent = '未配对';
  notice(message || '');
  controls();
}

function hidePairGate() {
  if (!document.body.classList.contains('unpaired')) return;
  document.body.classList.remove('unpaired');
  $('pair-gate').hidden = true;
  controls();
}

async function api(path, data) {
  const r = await fetch(
    path,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  );
  if (!r.ok) {
    let code = '';
    try {
      code = (await r.json()).error || '';
    } catch {}
    const message =
      r.status === 401
        ? '这台设备尚未配对或配对已失效，请输入桌面端显示的六位配对码。'
        : code === 'INVALID_CWD'
          ? '目标工作目录不存在或不是有效的绝对路径。'
          : code === 'THREAD_CREATE_FORBIDDEN'
            ? '当前设备仅授权访问指定会话，无法新建会话。'
            : code === 'THREAD_START_FAILED'
              ? '创建新会话失败，请稍后重试。'
              : r.status === 409
                ? '任务或审批状态已变化，请刷新会话。'
                : '无法完成操作（' + r.status + '），请检查连接。';
    throw Object.assign(Error(message), { status: r.status, code });
  }
  return r.json();
}

/* ---- Sidebar & Thread Grouping ---- */
function threadIndicator(t) {
  const pending = (t.id === threadId ? cards.size : 0) || t.pendingApprovals || 0;
  if (pending > 0) return 'waiting';
  const st = t.id === threadId && latestStatus ? latestStatus : t.status?.type;
  if (st === 'active' || st === 'inProgress') return 'running';
  return 'idle';
}

const UNGROUPED_KEY = '__ungrouped__';
const normalizeDirPath = (path) => String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');

function isScratchCwd(rawPath) {
  const p = normalizeDirPath(rawPath);
  if (!p) return true;
  const root = normalizeDirPath(scratchRoot);
  if (root) {
    const lp = p.toLowerCase();
    const lr = root.toLowerCase();
    if (lp === lr || lp.startsWith(lr + '/')) return true;
  }
  return /(?:^|\/)documents\/codex(?:\/|$)/i.test(p);
}

function matchProjectWorkspace(rawPath) {
  const cwd = normalizeDirPath(rawPath);
  if (!cwd || isScratchCwd(cwd)) return null;
  const known = workspacesCatalog
    .map((workspace) => ({ path: normalizeDirPath(workspace?.path), name: workspace?.name || '' }))
    .filter((workspace) => workspace.path)
    .sort((a, b) => b.path.length - a.path.length);
  const hit = known.find((w) => cwd === w.path || cwd.toLowerCase().startsWith(w.path.toLowerCase() + '/'));
  if (hit) return { path: hit.path, name: hit.name || basename(hit.path) };
  if (projectsAuthoritative) return null;
  return { path: cwd, name: basename(cwd) };
}

function groupThreads(records) {
  const ordered = [...records].sort((a, b) => {
    return threadRecency(b) - threadRecency(a);
  });
  const ungrouped = [];
  const map = new Map();
  for (const t of ordered) {
    const project = matchProjectWorkspace(t.cwd);
    if (!project) {
      ungrouped.push(t);
      continue;
    }
    const groupName = project.name || basename(project.path);
    if (!map.has(groupName)) map.set(groupName, { cwd: project.path, items: [] });
    map.get(groupName).items.push(t);
  }
  const groups = [];
  for (const [name, entry] of map) {
    const { cwd, items: list } = entry;
    const hasWaiting = list.some((t) => threadIndicator(t) === 'waiting');
    const hasRunning = list.some((t) => threadIndicator(t) === 'running');
    const latest = list.reduce((m, t) => Math.max(m, threadRecency(t)), 0);
    groups.push({ key: name, name, cwd, ungrouped: false, items: list, hasWaiting, hasRunning, latest });
  }
  if (ungrouped.length) {
    groups.push({
      key: UNGROUPED_KEY,
      name: '',
      cwd: '',
      ungrouped: true,
      items: ungrouped,
      hasWaiting: ungrouped.some((t) => threadIndicator(t) === 'waiting'),
      hasRunning: ungrouped.some((t) => threadIndicator(t) === 'running'),
      latest: ungrouped.reduce((m, t) => Math.max(m, threadRecency(t)), 0),
    });
  }
  return groups;
}

function renderSidebar() {
  const root = $('conv-list');
  const q = sidebarSearch.trim().toLowerCase();
  const filtered = threadRecords.filter((t) => {
    const ind = threadIndicator(t);
    if (sidebarFilter === 'running' && ind !== 'running' && ind !== 'waiting') return false;
    if (sidebarFilter === 'waiting' && ind !== 'waiting') return false;
    if (q) {
      const hay = [t.name, t.title, t.preview, t.cwd, t.id].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    root.replaceChildren(create('div', q || sidebarFilter !== 'all' ? '暂无符合条件的会话' : '暂无已共享的会话', 'list-empty'));
    return;
  }

  const groups = groupThreads(filtered);
  root.replaceChildren(
    ...groups.map((grp, groupIndex) => {
      const collapsed = !grp.ungrouped && collapsedGroups.has(grp.key);
      const expanded = expandedGroups.has(grp.key);
      const listId = 'workspace-group-list-' + groupIndex;
      const sec = create(
        'section',
        '',
        'ws-group' + (grp.ungrouped ? ' is-ungrouped' : '') + (collapsed ? ' collapsed' : ''),
      );
      if (!grp.ungrouped) {
        const headRow = create('div', '', 'ws-group-head-row');
        const head = create('button', '', 'ws-group-head');
        head.type = 'button';
        head.setAttribute('aria-expanded', String(!collapsed));
        head.setAttribute('aria-controls', listId);
        head.title = collapsed ? '展开工作区' : '收起工作区';
        const folder = create('span', '', 'ws-group-folder');
        folder.append(svgIcon('folder', 15));
        const chev = create('span', '', 'ws-group-chevron');
        chev.append(svgChevron().firstElementChild);
        head.append(folder, chev, create('span', grp.name, 'ws-group-name'), create('span', String(grp.items.length), 'ws-group-count'));
        head.onclick = () => {
          if (collapsedGroups.has(grp.key)) collapsedGroups.delete(grp.key);
          else collapsedGroups.add(grp.key);
          saveCollapsedGroups(collapsedGroups);
          renderSidebar();
        };
        headRow.append(head);
        if (canCreateThread && !readOnly && !snapshotOnly && grp.cwd) {
          const quickNew = create('button', '', 'ws-group-new');
          quickNew.type = 'button';
          quickNew.title = '在 ' + grp.name + ' 新建会话';
          quickNew.setAttribute('aria-label', quickNew.title);
          quickNew.append(svgIcon('plus', 14));
          quickNew.onclick = (e) => {
            e.stopPropagation();
            startNewDraft(grp.cwd);
          };
          headRow.append(quickNew);
        }
        sec.append(headRow);
      }

      const listEl = create('div', '', 'ws-group-items');
      listEl.id = listId;
      listEl.hidden = collapsed;
      const visibleItems = expanded ? grp.items : grp.items.slice(0, MAX_VISIBLE_THREADS);
      for (const t of visibleItems) {
        const ind = threadIndicator(t);
        const active = !draftMode && t.id === threadId;
        const btn = create('button', '', 'conv-item' + (active ? ' active' : ''));
        btn.type = 'button';
        btn.setAttribute('role', 'listitem');

        const main = create('div', '', 'conv-main');
        const top = create('div', '', 'conv-top');
        const displayTitle = t.name || t.title || t.preview || t.id;
        top.append(create('span', displayTitle, 'conv-name'));

        const slot = create('span', '', 'conv-status-slot');
        if (ind === 'waiting') slot.append(create('span', '', 'conv-wait-dot'));
        else if (ind === 'running') slot.append(create('span', '', 'conv-spinner'));
        else {
          const rel = compactRel(t.recencyAt ?? t.updatedAt);
          if (rel) slot.append(create('span', rel, 'conv-time'));
        }
        top.append(slot);
        main.append(top);

        const foot = create('div', '', 'conv-foot');
        if (ind === 'waiting') foot.append(create('span', '等待审批', 'conv-wait-label'));
        else if (ind === 'running') foot.append(create('span', 'Working', 'conv-run-label'));
        const previewText = t.preview && t.preview !== displayTitle ? t.preview : '';
        if (previewText) foot.append(create('span', previewText, 'conv-foot-text'));
        if (foot.childElementCount) main.append(foot);

        btn.append(main);
        btn.onclick = () => {
          $('threads').value = t.id;
          $('view-app').classList.add('in-chat');
          select(t.id).catch((e) => notice(e.message));
        };
        listEl.append(btn);
      }
      sec.append(listEl);
      if (!collapsed && grp.items.length > MAX_VISIBLE_THREADS) {
        const more = create('button', expanded ? '收起' : '展开显示', 'ws-group-more');
        more.type = 'button';
        more.onclick = (e) => {
          e.stopPropagation();
          if (expandedGroups.has(grp.key)) expandedGroups.delete(grp.key);
          else expandedGroups.add(grp.key);
          saveExpandedGroups(expandedGroups);
          renderSidebar();
        };
        sec.append(more);
      }
      return sec;
    }),
  );
}

function renderQueuePills() {
  const root = $('queue-pills');
  if (!queuedMessages.length) {
    root.hidden = true;
    root.replaceChildren();
    return;
  }
  root.hidden = false;
  root.replaceChildren(
    ...queuedMessages.map((text, idx) => {
      const chip = create('div', '', 'queue-pill');
      chip.append(create('span', '排队 #' + (idx + 1), 'queue-tag'), create('span', text, 'queue-text'));
      return chip;
    }),
  );
}

function openLightbox(src, alt = '预览图片') {
  if (!src) return;
  $('lightbox-img').src = src;
  $('lightbox-img').alt = alt || '预览图片';
  $('lightbox').classList.remove('hidden');
}

function closeLightbox() {
  $('lightbox').classList.add('hidden');
  $('lightbox-img').removeAttribute('src');
}

function videoDownloadUrl(src) {
  if (!src.startsWith('/api/media/')) return src;
  return src + (src.includes('?') ? '&' : '?') + 'download=1';
}

function openVideoPreview(src, label = '视频预览') {
  if (!src) return;
  closeLightbox();
  const modal = $('video-preview');
  const player = $('video-player');
  const status = $('video-status');
  const title = label || '视频预览';
  $('video-title').textContent = title;
  $('video-meta').textContent = src.startsWith('/api/media/') ? '视频预览 · 支持拖动进度' : '视频链接';
  $('video-download').href = videoDownloadUrl(src);
  $('video-open').href = src;
  status.hidden = true;
  status.textContent = '';
  player.pause();
  player.removeAttribute('src');
  player.load();
  modal.classList.remove('hidden');
  modal.setAttribute('aria-label', title + ' · 视频预览');
  player.setAttribute('src', src);
  player.load();
  const playback = player.play();
  if (playback?.catch) playback.catch(() => {});
}

function closeVideoPreview() {
  const modal = $('video-preview');
  if (!modal || modal.classList.contains('hidden')) return;
  const player = $('video-player');
  player.pause();
  player.removeAttribute('src');
  player.load();
  $('video-status').hidden = true;
  modal.classList.add('hidden');
}

function closePopovers() {
  modelMenuTarget = null;
  $('model-popover').classList.add('hidden');
  $('permission-popover').classList.add('hidden');
  $('workspace-popover').classList.add('hidden');
  $('btn-model-picker').setAttribute('aria-expanded', 'false');
  $('btn-permission-picker').setAttribute('aria-expanded', 'false');
  $('btn-workspace-picker').setAttribute('aria-expanded', 'false');
}

const NO_WORKSPACE_SEARCH_TERMS = '不在项目中工作 不选择工作区 无工作区 无项目 不绑定工作区 no project none';

function getWorkspaceOptions() {
  const seen = new Set();
  const options = [];
  const add = (rawPath, explicitName) => {
    const p = normalizeDirPath(rawPath);
    if (!p || isScratchCwd(p)) return;
    const key = p.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    options.push({
      path: p,
      name: explicitName || basename(p) || p,
      dirHint: dirnameHint(p),
      isDefault: Boolean(defaultCwd && p.toLowerCase() === normalizeDirPath(defaultCwd).toLowerCase()),
    });
  };
  if (selectedWorkspaceCwd) add(selectedWorkspaceCwd);
  for (const w of workspacesCatalog) add(w.path, w.name);
  if (!projectsAuthoritative) {
    if (defaultCwd) add(defaultCwd);
    for (const t of threadRecords) if (t.cwd) add(t.cwd);
  }
  return options;
}

function renderWorkspaceTrigger() {
  const triggerBtn = $('btn-workspace-picker');
  const iconEl = $('ws-trigger-ic');
  const opts = getWorkspaceOptions();
  const cur = selectedWorkspaceCwd ? opts.find((o) => o.path === selectedWorkspaceCwd) : null;
  if (cur) {
    triggerBtn?.classList.remove('is-none');
    if (iconEl) iconEl.replaceChildren(svgIcon('folder', 15));
    $('ws-trigger-label').textContent = cur.name;
    $('ws-trigger-path').textContent = cur.dirHint || cur.path;
    $('ws-trigger-path').classList.remove('hidden');
  } else if (selectedWorkspaceCwd) {
    triggerBtn?.classList.remove('is-none');
    if (iconEl) iconEl.replaceChildren(svgIcon('folder', 15));
    $('ws-trigger-label').textContent = basename(selectedWorkspaceCwd) || selectedWorkspaceCwd;
    $('ws-trigger-path').textContent = dirnameHint(selectedWorkspaceCwd) || selectedWorkspaceCwd;
    $('ws-trigger-path').classList.remove('hidden');
  } else {
    triggerBtn?.classList.add('is-none');
    if (iconEl) iconEl.replaceChildren(svgIcon('spark', 15));
    $('ws-trigger-label').textContent = '不在项目中工作';
    $('ws-trigger-path').textContent = '不选择工作区';
    $('ws-trigger-path').classList.remove('hidden');
  }
}

function renderWorkspacePopover() {
  const listEl = $('workspace-popover-list');
  const opts = getWorkspaceOptions();
  $('ws-picker-search-wrap').classList.toggle('hidden', opts.length < 6);
  const q = workspaceSearch.trim().toLowerCase();
  const filtered = q
    ? opts.filter((o) => `${o.name} ${o.dirHint} ${o.path}`.toLowerCase().includes(q))
    : opts;
  const showNoWorkspace = !q || NO_WORKSPACE_SEARCH_TERMS.includes(q);

  const nodes = [];
  if (showNoWorkspace) {
    const active = !selectedWorkspaceCwd;
    const row = create('button', '', 'ws-pick-row is-none' + (active ? ' active' : ''));
    row.type = 'button';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(active));
    row.dataset.wsPath = '';
    row.dataset.wsNone = '1';
    const ic = create('span', '', 'ws-pick-ic');
    ic.append(svgIcon('spark', 15));
    const stack = create('span', '', 'ws-pick-text');
    stack.append(create('span', '不在项目中工作', 'ws-pick-name'));
    stack.append(create('span', '不选择工作区，直接开始新会话', 'ws-pick-path'));
    row.append(ic, stack);
    if (active) row.append(create('span', '✓', 'pop-check'));
    row.onclick = () => {
      selectedWorkspaceCwd = null;
      renderWorkspaceTrigger();
      closePopovers();
      controls();
    };
    nodes.push(row);
    if (filtered.length) nodes.push(create('div', '', 'ws-pick-divider'));
  }

  if (!filtered.length && !showNoWorkspace) {
    nodes.push(create('div', '未找到匹配目录', 'list-empty'));
  } else {
    for (const o of filtered) {
      const active = selectedWorkspaceCwd === o.path;
      const row = create('button', '', 'ws-pick-row' + (active ? ' active' : ''));
      row.type = 'button';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(active));
      row.dataset.wsPath = o.path;
      const ic = create('span', '', 'ws-pick-ic');
      ic.append(svgIcon('folder', 15));
      const stack = create('span', '', 'ws-pick-text');
      stack.append(create('span', o.name, 'ws-pick-name'));
      stack.append(create('span', o.dirHint || o.path, 'ws-pick-path'));
      row.append(ic, stack);
      if (active) row.append(create('span', '✓', 'pop-check'));
      row.onclick = () => {
        selectedWorkspaceCwd = o.path;
        renderWorkspaceTrigger();
        closePopovers();
        controls();
      };
      nodes.push(row);
    }
  }
  listEl.replaceChildren(...nodes);
}

async function loadWorkspaces() {
  if (snapshotOnly || document.body.classList.contains('unpaired')) return;
  try {
    const data = await api('/api/workspaces');
    workspacesLoaded = true;
    canCreateThread = Boolean(data?.canCreate) && !snapshotOnly && !readOnly;
    projectsAuthoritative = Boolean(data?.projectsAuthoritative);
    scratchRoot = typeof data?.scratchRoot === 'string' ? data.scratchRoot : '';
    defaultCwd = typeof data?.defaultCwd === 'string' ? data.defaultCwd : '';
    workspacesCatalog = Array.isArray(data?.workspaces) ? data.workspaces : [];
    if (selectedWorkspaceCwd === undefined) {
      selectedWorkspaceCwd = defaultCwd || workspacesCatalog[0]?.path || null;
    }
    renderWorkspaceTrigger();
    renderSidebar();
    controls();
  } catch {
    canCreateThread = false;
  }
}

function renderQuota() {
  const button = $('quota-button');
  const value = $('quota-button-value');
  const details = $('quota-details');
  const plan = $('quota-popover-plan');
  if (!value || !details || !plan) return;
  const usage = quota?.usage;
  plan.textContent = quota?.plan?.label || '';
  if (!usage) {
    value.textContent = quotaLoading ? '读取中' : '—';
    button.style.setProperty('--quota-five-angle', '0turn');
    button.style.setProperty('--quota-week-end', '0.5turn');
    button.title = quotaLoading ? '正在读取额度' : '暂无额度数据';
    details.replaceChildren(create('div', quotaLoading ? '正在读取额度…' : '暂无额度数据', 'quota-empty'));
    return;
  }
  const unlimitedFiveHour = isPro100OrHigher(quota?.plan?.type || usage.planType);
  const fiveHourRemaining = unlimitedFiveHour ? 100 : quotaRemaining(usage.primary);
  const weekRemaining = quotaRemaining(usage.secondary);
  const fiveHour = unlimitedFiveHour ? '无限制' : fiveHourRemaining == null ? '暂无数据' : `剩余 ${fiveHourRemaining}%`;
  const week = weekRemaining == null ? '暂无数据' : `剩余 ${weekRemaining}%`;
  button.style.setProperty('--quota-five-angle', `${(fiveHourRemaining || 0) / 200}turn`);
  button.style.setProperty('--quota-week-end', `${0.5 + (weekRemaining || 0) / 200}turn`);
  value.textContent = '5h\n周';
  button.title = `5 小时额度${fiveHour}，周额度${week}`;
  button.setAttribute('aria-label', `查看额度详情。5 小时额度${fiveHour}，周额度${week}`);
  details.replaceChildren(
    quotaDetailRow('5 小时额度', usage.primary, unlimitedFiveHour),
    quotaDetailRow('周额度', usage.secondary),
  );
}

async function loadQuota() {
  if (quotaLoading || document.body.classList.contains('unpaired')) return;
  quotaLoading = true;
  renderQuota();
  try {
    quota = await api('/api/account');
  } catch {
    quota = null;
  } finally {
    quotaLoading = false;
    renderQuota();
  }
}

function startQuotaSync() {
  if (quotaTimer) return;
  void loadQuota();
  quotaTimer = setInterval(() => void loadQuota(), 30000);
}

function startNewDraft(cwdOverride = undefined) {
  if (!canCreateThread || readOnly || snapshotOnly) return;
  closePopovers();
  const prevThread = threadRecords.find((t) => t.id === threadId);
  const comingFromThread = !draftMode && !!threadId;
  revision++;
  clearTimeout(pollTimer);
  clearTimeout(listTimer);
  draftMode = true;
  threadId = null;
  loadingThread = false;
  snapshotLoadedFor = null;
  if (cwdOverride !== undefined) {
    selectedWorkspaceCwd = cwdOverride && !isScratchCwd(cwdOverride) ? cwdOverride : null;
  } else if (comingFromThread) {
    const matched = matchProjectWorkspace(prevThread?.cwd);
    selectedWorkspaceCwd = matched ? matched.path : null;
  } else if (selectedWorkspaceCwd === undefined) {
    selectedWorkspaceCwd = defaultCwd || workspacesCatalog[0]?.path || null;
  }
  if (comingFromThread) {
    $('message').value = '';
    $('message').style.height = 'auto';
    pendingImages = [];
    renderPendingImages();
  }
  reset();
  notice('');
  ensureStream();
  if (!modelsLoaded) void loadModels();
  if (!workspacesLoaded) void loadWorkspaces();
  $('view-app').classList.add('in-chat');
  renderWorkspaceTrigger();
  controls();
  if (window.matchMedia('(pointer: fine)').matches) $('message').focus();
}

function resolveModelRecord(rawId) {
  const id = String(rawId || '').trim();
  if (!id || !modelCatalog.models.length) return null;
  return (
    modelCatalog.models.find((m) => m.model === id) ||
    modelCatalog.models.find((m) => m.model.endsWith('/' + id) || id.endsWith('/' + m.model)) ||
    null
  );
}

function currentModelRecord() {
  return (
    resolveModelRecord(selectedModel) ||
    resolveModelRecord(modelCatalog.defaultModel) ||
    modelCatalog.models.find((m) => m.isDefault) ||
    modelCatalog.models[0] ||
    null
  );
}

function applySyncedSettings(s) {
  if (!s) return;
  if (s.model) {
    const rec = resolveModelRecord(s.model);
    selectedModel = rec ? rec.model : s.model;
  }
  if (s.effort) {
    selectedEffort = s.effort;
  }
  if (s.permission && PERMISSION_MODES.some((p) => p.id === s.permission)) {
    selectedPermission = s.permission;
  }
  renderModelTrigger();
  renderPermTrigger();
  if (!$('model-popover').classList.contains('hidden')) renderModelPopover();
  if (!$('permission-popover').classList.contains('hidden')) renderPermPopover();
}

async function syncSettingsToDesktop(patch) {
  if (!threadId || !online || snapshotOnly || readOnly) return;
  try {
    const updated = await api(route() + '/settings', patch);
    applySyncedSettings(updated);
  } catch (e) {
    showToast(e.message || '同步设置失败');
  }
}

function shortModelName(rec) {
  return (rec?.displayName || rec?.model || '').replace(/\s*·\s*[^·]+$/, '');
}

function renderModelTrigger() {
  const rec = currentModelRecord();
  const labelText = rec ? shortModelName(rec) : selectedModel || modelCatalog.defaultModel || '模型';
  $('model-trigger-label').textContent = labelText;
  const eff = selectedEffort || rec?.defaultReasoningEffort || modelCatalog.defaultEffort || '';
  const pill = $('model-effort-badge');
  if (eff) {
    pill.textContent = effortLabel(eff);
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
  }
}

function renderPermTrigger() {
  const mode = PERMISSION_MODES.find((p) => p.id === selectedPermission) || PERMISSION_MODES[1];
  $('perm-trigger-label').textContent = mode.short;
  const btn = $('btn-permission-picker');
  btn.className = 'composer-perm-btn' + (mode.cls ? ' ' + mode.cls : '');
}

function renderModelPopover() {
  const body = $('model-popover-body');
  const nodes = [];
  const activeRec = currentModelRecord();
  const activeModelId = activeRec?.model || selectedModel;
  const activeEff = selectedEffort || activeRec?.defaultReasoningEffort || modelCatalog.defaultEffort || '';

  // Level 2: Reasoning effort submenu for the chosen model (aligned with Codex Desktop & Antigravity)
  const subRec = modelMenuTarget ? resolveModelRecord(modelMenuTarget) : null;
  if (subRec && subRec.supportedReasoningEfforts?.length) {
    const head = create('div', '', 'mp-subhead');
    const back = create('button', '‹ 返回', 'mp-back');
    back.type = 'button';
    back.onclick = () => {
      modelMenuTarget = null;
      renderModelPopover();
    };
    head.append(back, create('span', shortModelName(subRec), 'mp-subhead-title'));
    nodes.push(head);
    nodes.push(create('div', '思考强度', 'pop-head'));

    for (const eff of subRec.supportedReasoningEfforts) {
      const isSel = activeModelId === subRec.model && activeEff === eff;
      const row = create('button', '', 'mp-row' + (isSel ? ' active' : ''));
      row.type = 'button';
      row.dataset.effort = eff;
      const stack = create('div', '', 'mp-row-stack');
      const title = create('div', '', 'mp-row-title');
      title.append(create('span', effortLabel(eff)));
      if (subRec.defaultReasoningEffort === eff) title.append(create('span', '默认', 'pop-badge'));
      stack.append(title);
      const hint = effortHint(eff);
      if (hint) stack.append(create('div', hint, 'mp-row-desc'));
      row.append(stack);
      if (isSel) row.append(create('span', '✓', 'pop-check'));
      row.onclick = () => {
        selectedModel = subRec.model;
        selectedEffort = eff;
        renderModelTrigger();
        closePopovers();
        void syncSettingsToDesktop({ model: selectedModel, effort: selectedEffort });
      };
      nodes.push(row);
    }
    body.replaceChildren(...nodes);
    return;
  }

  // Level 1: Model list (no "Follow desktop" placeholder — directly synced with desktop)
  nodes.push(create('div', '选择模型', 'pop-head'));
  for (const m of modelCatalog.models) {
    const isSel = activeModelId === m.model;
    const hasEfforts = Array.isArray(m.supportedReasoningEfforts) && m.supportedReasoningEfforts.length > 1;
    const row = create('button', '', 'mp-row' + (isSel ? ' active' : ''));
    row.type = 'button';
    row.dataset.model = m.model;
    const stack = create('div', '', 'mp-row-stack');
    const title = create('div', '', 'mp-row-title');
    title.append(create('span', m.displayName || m.model));
    if (m.isDefault) title.append(create('span', '默认', 'pop-badge'));
    stack.append(title);
    if (m.description) stack.append(create('div', m.description, 'mp-row-desc'));
    row.append(stack);

    const right = create('span', '', 'mp-row-right');
    if (hasEfforts) {
      if (isSel && activeEff) right.append(create('span', effortLabel(activeEff), 'mp-cur-var'));
      right.append(create('span', '›', 'mp-chevron'));
    } else if (isSel) {
      right.append(create('span', '✓', 'pop-check'));
    }
    row.append(right);

    row.onclick = () => {
      if (hasEfforts) {
        modelMenuTarget = m.model;
        renderModelPopover();
      } else {
        selectedModel = m.model;
        selectedEffort = m.defaultReasoningEffort || '';
        renderModelTrigger();
        closePopovers();
        void syncSettingsToDesktop({
          model: selectedModel,
          ...(selectedEffort ? { effort: selectedEffort } : {}),
        });
      }
    };
    nodes.push(row);
  }

  if (!modelCatalog.models.length) {
    nodes.push(create('div', '暂未获取到模型列表', 'mp-row-desc'));
  }
  body.replaceChildren(...nodes);
}

function renderPermPopover() {
  const body = $('permission-popover-body');
  const nodes = [create('div', '执行权限', 'pop-head')];
  for (const p of PERMISSION_MODES) {
    const active = selectedPermission === p.id;
    const row = create('button', '', 'perm-row' + (active ? ' active' : ''));
    row.type = 'button';
    row.dataset.perm = p.id;
    const stack = create('div', '', 'perm-row-stack');
    const title = create('div', '', 'perm-row-title');
    title.append(create('span', p.title));
    if (p.badge) title.append(create('span', p.badge, 'pop-badge warn'));
    stack.append(title, create('div', p.desc, 'perm-row-desc'));
    row.append(stack);
    if (active) row.append(create('span', '✓', 'pop-check'));
    row.onclick = () => {
      selectedPermission = p.id;
      renderPermTrigger();
      closePopovers();
      void syncSettingsToDesktop({ permission: selectedPermission });
    };
    nodes.push(row);
  }
  body.replaceChildren(...nodes);
}

async function loadModels() {
  if (snapshotOnly || document.body.classList.contains('unpaired')) return;
  try {
    const data = await api('/api/models');
    if (Array.isArray(data?.models)) {
      modelCatalog = {
        models: data.models,
        defaultModel: data.defaultModel || null,
        defaultEffort: data.defaultEffort || null,
        defaultPermission: data.defaultPermission || 'auto',
      };
      modelsLoaded = true;
      if (!selectedModel && modelCatalog.defaultModel) {
        const rec = resolveModelRecord(modelCatalog.defaultModel);
        selectedModel = rec ? rec.model : modelCatalog.defaultModel;
      } else if (selectedModel) {
        const rec = resolveModelRecord(selectedModel);
        if (rec) selectedModel = rec.model;
      }
      if (!selectedEffort && modelCatalog.defaultEffort) selectedEffort = modelCatalog.defaultEffort;
      if (!selectedPermission && modelCatalog.defaultPermission) selectedPermission = modelCatalog.defaultPermission;
      renderModelTrigger();
      renderPermTrigger();
    }
  } catch {}
}

function renderPendingImages() {
  const root = $('composer-attachments');
  if (!pendingImages.length) {
    root.classList.add('hidden');
    root.replaceChildren();
    return;
  }
  root.classList.remove('hidden');
  root.replaceChildren(
    ...pendingImages.map((img) => {
      const box = create('div', '', 'att-thumb');
      const el = create('img');
      el.src = img.dataUrl;
      el.alt = img.name || '待发送图片';
      el.onclick = () => openLightbox(img.dataUrl, img.name);
      const rm = create('button', '×', 'att-remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', '移除图片');
      rm.onclick = (e) => {
        e.stopPropagation();
        pendingImages = pendingImages.filter((x) => x.id !== img.id);
        renderPendingImages();
        controls();
      };
      box.append(el, rm);
      return box;
    }),
  );
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

async function encodeImageFile(file) {
  const rawUrl = await readFileAsDataUrl(file);
  if (!rawUrl.startsWith('data:image/')) throw new Error('仅支持图片文件');
  // Small supported PNG/JPEG/WEBP/GIF files can be sent directly; large images are resized via canvas.
  const isSupported = /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(rawUrl);
  if (isSupported && file.size <= 1.5 * 1024 * 1024) return rawUrl;
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = rawUrl;
    });
    const maxDim = 1920;
    let { naturalWidth: w, naturalHeight: h } = img;
    if (!w || !h) return rawUrl;
    if (w > maxDim || h > maxDim) {
      const scale = Math.min(maxDim / w, maxDim / h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    const outMime = file.type === 'image/png' && file.size < 2 * 1024 * 1024 ? 'image/png' : 'image/jpeg';
    return canvas.toDataURL(outMime, 0.86);
  } catch {
    if (isSupported) return rawUrl;
    throw new Error('图片格式不受支持');
  }
}

async function addImageFiles(fileList) {
  const files = [...(fileList || [])].filter((f) => f && f.type?.startsWith('image/'));
  if (!files.length) return;
  for (const file of files) {
    if (pendingImages.length >= MAX_UPLOAD_IMAGES) {
      showToast(`每次最多添加 ${MAX_UPLOAD_IMAGES} 张图片`);
      break;
    }
    try {
      const dataUrl = await encodeImageFile(file);
      if (dataUrl.length > 7.5 * 1024 * 1024) {
        showToast('图片过大，请选择更小的图片');
        continue;
      }
      pendingImages.push({ id: ++imageSeq, name: file.name || 'image.png', dataUrl });
    } catch (e) {
      showToast(e.message || '图片处理失败');
    }
  }
  renderPendingImages();
  controls();
}

function controls() {
  const unpaired = document.body.classList.contains('unpaired');
  const card = draftMode ? null : threadRecords.find((t) => t.id === threadId);
  const running = !draftMode && online && !!turnId && !snapshotOnly;
  const hasPayload = Boolean($('message').value.trim()) || pendingImages.length > 0;
  const allowCreate = canCreateThread && !readOnly && !snapshotOnly && !unpaired;

  $('health-pill').className = 'status-dot-wrap ' + (online ? 'ok' : unpaired ? 'connecting' : 'err');
  $('status').textContent = unpaired ? '未配对' : online ? '在线' : '未连接';
  $('status').classList.toggle('live', online && !unpaired);

  $('btn-new-conv').hidden = !allowCreate;
  $('draft-canvas').hidden = !draftMode;
  $('chat-stream').hidden = draftMode;
  if (draftMode) $('jump-bottom').hidden = true;

  const displayTitle = draftMode
    ? '新会话'
    : card
      ? card.name || card.title || card.preview || card.id
      : '选择一个会话';
  const activeCwd = draftMode ? selectedWorkspaceCwd : card?.cwd || currentThreadCwd;
  const matchedProject = matchProjectWorkspace(activeCwd);
  const folder = matchedProject ? matchedProject.name : '';
  $('thread-title').textContent = displayTitle;
  $('empty-title').textContent = displayTitle;
  $('empty-cwd').textContent = folder;
  $('empty-cwd').hidden = !folder;
  $('chat-run-dot').classList.toggle('hidden', !running);
  $('btn-jump-approval').classList.toggle('hidden', cards.size === 0);

  const otherNeedsAttention = threadRecords.some((t) => t.id !== threadId && threadIndicator(t) === 'waiting');
  $('back-badge').classList.toggle('hidden', !otherNeedsAttention);

  $('compose').hidden = readOnly;
  $('composer-config-bar').hidden = readOnly || snapshotOnly;
  $('bell').hidden = snapshotOnly;
  $('message').disabled = !online || readOnly || loadingThread || (!threadId && !draftMode);
  $('btn-add-image').classList.toggle(
    'disabled',
    !online || readOnly || loadingThread || snapshotOnly || (!threadId && !draftMode),
  );
  $('btn-model-picker').disabled = !online || readOnly || loadingThread || (!threadId && !draftMode);
  $('btn-permission-picker').disabled = !online || readOnly || loadingThread || (!threadId && !draftMode);

  $('stop').hidden = !running;
  $('send').disabled = !online || busy || readOnly || loadingThread || (!threadId && !draftMode) || !hasPayload;
  $('send').classList.toggle('has-text', hasPayload && online && !readOnly && !loadingThread && (!!threadId || draftMode));
  $('send').classList.toggle('steer-accent', running && sendMode === 'steer');

  $('send-mode').hidden = !running;
  $('composer-meta-bar').hidden = !running;
  renderContextUsage();

  for (const btn of $('send-mode').querySelectorAll('button')) {
    const selected = btn.dataset.mode === sendMode;
    btn.classList.toggle('selected', selected);
    btn.setAttribute('aria-pressed', String(selected));
  }

  $('message').placeholder = !online
    ? '等待连接…'
    : loadingThread
      ? '正在加载会话…'
      : draftMode
        ? '输入首条指令，发起新会话…'
        : snapshotOnly
          ? '排队追问…'
          : running
            ? sendMode === 'steer'
              ? '引导当前任务…'
              : '排队下一条指令…'
            : '输入指令，发送给桌面 Codex…';

  $('hint').textContent = !online
    ? '等待连接'
    : loadingThread
      ? '正在同步会话历史…'
      : draftMode
        ? '按发送创建并启动新会话'
        : snapshotOnly
          ? readOnly
            ? '只读快照 · 请在 Mac 上操作'
            : queueNotice || '追问将排队，审批请在 Mac 上操作'
          : running
            ? sendMode === 'steer'
              ? '引导模式 · 立即注入当前任务'
              : '排队模式 · 当前轮次结束后自动执行'
            : '按发送开始新一轮';

  // The active turn already exposes its current work in the stream (for
  // example, the "正在思考…" disclosure). Keep the footer for states that
  // have no inline status, such as an empty response stream or thread loading,
  // and for approval prompts that need attention.
  const hasInlineWorkingStatus =
    running &&
    !cards.size &&
    !loadingThread &&
    Boolean($('log').querySelector('.thought-disclosure.is-active, .step-group.is-active'));
  $('stream-working').hidden =
    draftMode || hasInlineWorkingStatus || (!running && !cards.size && !loadingThread);
  $('working-label').textContent = loadingThread
    ? '正在加载会话'
    : cards.size
      ? '等待你的审批决定'
      : 'Working';
  $('working-label').classList.toggle('is-warn', cards.size > 0 && !loadingThread);
  $('working-focus').textContent = loadingThread || cards.size ? '' : activeWorkingFocus;

  $('empty-chat').hidden =
    draftMode || loadingThread || !threadId || $('log').childElementCount > 0 || cards.size > 0;

  for (const btn of $('approvals').querySelectorAll('.actions button')) btn.disabled = !online;
  renderModelTrigger();
  renderPermTrigger();
  renderQueuePills();
  renderAggregatedChanges();
  renderSidebar();
}

function signal(message) {
  if (notify && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(message, { tag: 'codex-bridge' });
    } catch {}
  }
}

$('bell').onclick = async () => {
  if (!('Notification' in window)) {
    showToast('当前浏览器仅支持页面内提示');
    return;
  }
  if (!notify && (await Notification.requestPermission()) !== 'granted') {
    showToast('浏览器未允许系统通知');
    return;
  }
  notify = !notify;
  $('bell').classList.toggle('on', notify);
  $('bell').title = notify ? '关闭通知' : '开启通知';
  $('bell').setAttribute('aria-label', $('bell').title);
  showToast(notify ? '通知已开启（需保持页面连接）' : '已关闭系统通知');
};

const streamEl = () => $('chat-stream');
const nearEnd = () => {
  const el = streamEl();
  return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
};
function updateJumpBtn() {
  const el = streamEl();
  const scrollable = el.scrollHeight - el.clientHeight > 180;
  $('jump-bottom').hidden = !scrollable || nearEnd();
}
function bottom() {
  const el = streamEl();
  el.scrollTop = el.scrollHeight;
  updateJumpBtn();
}
$('chat-stream').addEventListener('scroll', updateJumpBtn, { passive: true });
$('jump-bottom').onclick = bottom;

/* ---- Unified Diff & Aggregated Bottom File Changes ---- */
function diffStats(diff) {
  let added = 0,
    removed = 0;
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}

function renderNumberedDiff(diff) {
  const view = create('div', '', 'diff-view');
  const linesWrap = create('div', '', 'diff-lines');
  let oldNo = 1,
    newNo = 1;
  for (const raw of String(diff || '暂无差异').split('\n')) {
    if (/^(?:diff --git |index |--- |\+\+\+ )/.test(raw)) continue;
    if (raw.startsWith('@@')) {
      const m = /^@@\s*-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s*@@/.exec(raw);
      if (m) {
        oldNo = parseInt(m[1], 10) || oldNo;
        newNo = parseInt(m[2], 10) || newNo;
      }
      linesWrap.append(create('div', raw, 'diff-line hdr'));
      continue;
    }
    const row = create('div', '', 'diff-line');
    let ln = '',
      pfx = ' ',
      txt = raw;
    if (raw.startsWith('+')) {
      row.classList.add('ins');
      ln = String(newNo++);
      pfx = '+';
      txt = raw.slice(1);
    } else if (raw.startsWith('-')) {
      row.classList.add('del');
      ln = String(oldNo++);
      pfx = '-';
      txt = raw.slice(1);
    } else {
      row.classList.add('ctx');
      ln = String(newNo++);
      oldNo++;
      txt = raw.startsWith(' ') ? raw.slice(1) : raw;
    }
    row.append(create('span', ln, 'diff-ln'), create('span', pfx, 'diff-pfx'), create('span', txt, 'diff-txt'));
    linesWrap.append(row);
  }
  view.append(linesWrap);
  return view;
}

function fileView(change, { openByDefault = false, workspaceCwd = activeThreadCwd() } = {}) {
  const kind = change.kind || 'update';
  const tagMap = { add: ['A', 'added', '新增'], update: ['M', 'mod', '修改'], delete: ['D', 'deleted', '删除'] };
  const [tag, tagCls, actionText] = tagMap[kind] || ['M', 'mod', '变更'];
  const displayPath = formatDisplayPath(change.path, workspaceCwd);
  const displayMovePath = change.movePath ? formatDisplayPath(change.movePath, workspaceCwd) : '';
  const stats = diffStats(change.diff);

  const box = create('details', '', 'file-change');
  box.open = openByDefault;
  const sum = create('summary', '');
  const statusEl = create('span', tag, 'file-status-tag ' + tagCls);
  statusEl.title = actionText;
  statusEl.setAttribute('aria-label', actionText);
  const pathEl = create('span', '', 'file-change-path');
  pathEl.title = (change.path || '') + (change.movePath ? ' → ' + change.movePath : '');
  appendFormattedPath(pathEl, displayPath);
  if (displayMovePath) {
    pathEl.append(create('span', ' → ', 'file-path-arrow'));
    appendFormattedPath(pathEl, displayMovePath);
  }
  sum.append(svgChevron(), statusEl, pathEl);
  if (stats.added || stats.removed) {
    const statEl = create('span', '', 'diff-stat');
    if (stats.added) statEl.append(create('span', '+' + stats.added, 'diff-add'));
    if (stats.removed) statEl.append(create('span', '-' + stats.removed, 'diff-del'));
    sum.append(statEl);
  }
  box.append(sum, renderNumberedDiff(change.diff));
  return box;
}

function collectLatestTurnChanges() {
  // The bottom card describes the most recently completed turn. Walking every
  // turn in the thread makes the card grow with the conversation history.
  const latestTurn = turns.get(turnOrder.at(-1));
  const byPath = new Map();
  if (latestTurn) {
    for (const iid of latestTurn.itemOrder) {
      const data = latestTurn.items.get(iid);
      if (data?.type !== 'fileChange' || !Array.isArray(data.changes)) continue;
      for (const c of data.changes) byPath.set(c.path + '->' + (c.movePath || ''), c);
    }
  }
  return [...byPath.values()];
}

function renderAggregatedChanges() {
  const changes = collectLatestTurnChanges();
  const card = $('files-changed-card');
  // Show aggregated file changes at the bottom only after the turn finishes,
  // never inline or mid-execution.
  if (!changes.length || turnId) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  let added = 0,
    removed = 0;
  for (const c of changes) {
    const s = diffStats(c.diff);
    added += s.added;
    removed += s.removed;
  }
  $('files-changed-title').textContent = '修改了 ' + changes.length + ' 个文件';
  const statRoot = $('files-changed-stats');
  statRoot.replaceChildren();
  if (added) statRoot.append(create('span', '+' + added, 'diff-add'));
  if (removed) statRoot.append(create('span', '-' + removed, 'diff-del'));

  const workspaceCwd = activeThreadCwd();
  const opened = new Set([...$('files-changed-list').querySelectorAll('details[open]')].map((d) => d.dataset.path));
  $('files-changed-list').replaceChildren(
    ...changes.map((c) => {
      const view = fileView(c, { openByDefault: opened.has(c.path || ''), workspaceCwd });
      view.dataset.path = c.path || '';
      return view;
    }),
  );
}

/* ---- Pure DOM GFM Markdown & Lightweight Syntax Highlighter (Zero innerHTML) ---- */
const SHELL_LANGS = new Set(['sh', 'bash', 'zsh', 'shell', 'console', 'terminal']);
const HASH_NO_COMMENT_LANGS = /^(?:css|scss|less|html|xml|svg|c|cpp|java|rust|go|js|jsx|ts|tsx|json)$/;
const CODE_TOKEN_RE =
  /(\/\/[^\n]*|#(?!!\[)[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`)|((?:^|(?<=\s))--?[a-zA-Z0-9][\w-]*)|\b(sudo|git|npm|pnpm|yarn|node|npx|bash|zsh|sh|curl|ssh|scp|docker|kubectl|grep|rg|awk|sed|cat|ls|cd|rm|cp|mv|mkdir|chmod|chown|export|source|echo|const|let|var|function|return|async|await|import|from|default|class|extends|new|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|typeof|instanceof|in|of|true|false|null|undefined|def|elif|except|lambda|with|as|pass|yield|None|True|False|fn|pub|mut|impl|struct|enum|match|use|func|package|go|defer|interface|type|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN|ORDER|GROUP|BY|LIMIT)\b|\b(\d+(?:\.\d+){0,3}%?)\b/gm;

function appendHighlightedCode(codeEl, raw, lang) {
  const cleanLang = String(lang || '').trim().toLowerCase();
  if (!raw || cleanLang === 'text' || cleanLang === 'plain' || cleanLang === 'txt') {
    codeEl.append(document.createTextNode(raw || ''));
    return;
  }
  const isShell = SHELL_LANGS.has(cleanLang);
  let last = 0;
  CODE_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = CODE_TOKEN_RE.exec(raw)) !== null) {
    if (m.index > last) codeEl.append(document.createTextNode(raw.slice(last, m.index)));
    const [full, comment, str, flag, kw, num] = m;
    let cls = '';
    if (comment) {
      if (!(comment.startsWith('#') && HASH_NO_COMMENT_LANGS.test(cleanLang))) cls = 'hl-c';
    } else if (str) {
      cls = 'hl-s';
    } else if (flag) {
      if (isShell) cls = 'hl-fl';
    } else if (kw) {
      cls = 'hl-k';
    } else if (num) {
      cls = 'hl-n';
    }
    codeEl.append(cls ? create('span', full, cls) : document.createTextNode(full));
    last = m.index + full.length;
  }
  if (last < raw.length) codeEl.append(document.createTextNode(raw.slice(last)));
}

const ALERT_META = {
  NOTE: { cls: 'note', title: 'Note' },
  TIP: { cls: 'tip', title: 'Tip' },
  IMPORTANT: { cls: 'important', title: 'Important' },
  WARNING: { cls: 'warning', title: 'Warning' },
  CAUTION: { cls: 'caution', title: 'Caution' },
};

let activeMediaMap = null;
const VIDEO_FILE_RE = /\.(?:mp4|webm|mov|m4v|ogv)$/i;
const VIDEO_URL_PARAM_KEYS = ['path', 'file', 'name', 'filepath', 'file_path', 'source'];

function decodeMediaUrl(rawUrl) {
  let value = String(rawUrl || '').trim().replace(/^file:\/\//i, '');
  try {
    value = decodeURIComponent(value);
  } catch {}
  return value;
}

function isVideoReference(rawUrl, resolved = null) {
  const raw = String(rawUrl || '').trim();
  if (!raw) return false;
  if (resolved) return VIDEO_FILE_RE.test(decodeMediaUrl(raw).replace(/[?#].*$/, ''));
  if (!/^(?:https?:)?\/\//i.test(raw)) return false;
  try {
    const url = new URL(raw.startsWith('//') ? `http:${raw}` : raw, 'http://localhost');
    const candidates = [url.pathname, ...VIDEO_URL_PARAM_KEYS.map((key) => url.searchParams.get(key) || '')];
    return candidates.some((candidate) => {
      let value = candidate;
      try {
        value = decodeURIComponent(value);
      } catch {}
      return VIDEO_FILE_RE.test(value);
    });
  } catch {
    return VIDEO_FILE_RE.test(decodeMediaUrl(raw).replace(/[?#].*$/, ''));
  }
}

function videoFileName(rawUrl) {
  return basename(decodeMediaUrl(rawUrl).replace(/[?#].*$/, '')) || '视频';
}

function createVideoLink(rawUrl, fallbackLabel, videoSrc, depth = 0) {
  const fileName = videoFileName(rawUrl);
  const labelText = String(fallbackLabel || '').trim() || fileName;
  const plainLabel = labelText.replace(/[*_`~]/g, '');
  const link = create('a', '', 'md-video-link');
  link.href = videoSrc;
  link.dataset.videoSrc = videoSrc;
  link.setAttribute('aria-label', '预览视频：' + plainLabel);
  appendInlineMarkdown(link, labelText, depth + 1);
  link.onclick = (event) => {
    event.preventDefault();
    event.stopPropagation();
    openVideoPreview(videoSrc, plainLabel);
  };
  return link;
}

function createFileChip(rawUrl, fallbackLabel, depth = 0) {
  let decoded = rawUrl.replace(/^file:\/\//i, '');
  try {
    decoded = decodeURIComponent(decoded);
  } catch {}
  let lineSuffix = '';
  const hashMatch = /#L(\d+)(?:-L?(\d+))?$/i.exec(decoded);
  if (hashMatch) {
    lineSuffix = hashMatch[2] ? `:${hashMatch[1]}-${hashMatch[2]}` : `:${hashMatch[1]}`;
    decoded = decoded.slice(0, hashMatch.index);
  }
  const base = basename(decoded) || decoded;
  const trimmedLabel = String(fallbackLabel || '').trim();
  const chip = create('span', '', 'md-file-chip');
  chip.title = decoded + (hashMatch ? hashMatch[0] : '');
  if (trimmedLabel) {
    appendInlineMarkdown(chip, trimmedLabel, depth + 1);
  } else {
    chip.append(document.createTextNode(base));
  }
  const plainCheck = trimmedLabel.replace(/[*_`~]/g, '');
  if (lineSuffix && !/#L\d+|:\d+/.test(plainCheck)) {
    chip.append(create('span', lineSuffix, 'md-file-line'));
  }
  return chip;
}

const INLINE_RE_SOURCE =
  '(`{1,2})([^`\\n]+?)\\1|!\\[([^\\]]*)\\]\\(([^)\\s]+)\\)|\\[([^\\]]+)\\]\\(([^)\\s]+)\\)|\\*\\*([^*]+?)\\*\\*|__([^_]+?)__|~~([^~]+?)~~|\\*([^*\\n]+?)\\*';

function appendInlineMarkdown(parent, raw, depth = 0) {
  const text = String(raw || '');
  if (!text) return;
  if (depth >= 6) {
    parent.append(document.createTextNode(text));
    return;
  }
  // Always use a fresh RegExp instance per call so recursive inline formatting
  // (e.g. **bold** or [link](url)) never clobbers the caller's lastIndex.
  const re = new RegExp(INLINE_RE_SOURCE, 'g');
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
    const [, ticks, code, imgAlt, imgUrl, linkLabel, linkUrl, bold1, bold2, strike, italic] = m;
    if (ticks) {
      parent.append(create('code', code, 'inline-code'));
    } else if (imgUrl !== undefined) {
      const mappedMedia = activeMediaMap?.[imgUrl];
      if (isVideoReference(imgUrl, mappedMedia)) {
        parent.append(createVideoLink(imgUrl, imgAlt || '视频', mappedMedia || imgUrl, depth));
      } else {
        const resolved =
          mappedMedia ||
          (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(imgUrl) ? imgUrl : '');
        if (resolved) {
          const img = create('img', '', 'md-img');
          img.src = resolved;
          img.alt = imgAlt || '图片';
          img.loading = 'lazy';
          img.onclick = () => openLightbox(resolved, imgAlt || '图片');
          img.onerror = () => {
            img.replaceWith(createFileChip(imgUrl, imgAlt || '图片', depth));
          };
          parent.append(img);
        } else if (/^https?:\/\//i.test(imgUrl)) {
          const a = create('a');
          a.href = imgUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = imgAlt || imgUrl;
          parent.append(a);
        } else {
          parent.append(createFileChip(imgUrl, imgAlt || '图片', depth));
        }
      }
    } else if (linkLabel !== undefined && linkUrl !== undefined) {
      const mappedMedia = activeMediaMap?.[linkUrl];
      if (isVideoReference(linkUrl, mappedMedia)) {
        parent.append(createVideoLink(linkUrl, linkLabel || '视频', mappedMedia || linkUrl, depth));
      } else if (/^https?:\/\/|^mailto:/i.test(linkUrl)) {
        const a = create('a');
        a.href = linkUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        appendInlineMarkdown(a, linkLabel, depth + 1);
        parent.append(a);
      } else if (/^file:\/\//i.test(linkUrl) || /^\/[^/\s].*/.test(linkUrl)) {
        parent.append(createFileChip(linkUrl, linkLabel, depth));
      } else {
        parent.append(create('code', linkLabel.replace(/`/g, ''), 'inline-code'));
      }
    } else if (bold1 !== undefined || bold2 !== undefined) {
      const strong = create('strong');
      appendInlineMarkdown(strong, bold1 ?? bold2, depth + 1);
      parent.append(strong);
    } else if (strike !== undefined) {
      const del = create('del');
      appendInlineMarkdown(del, strike, depth + 1);
      parent.append(del);
    } else if (italic !== undefined) {
      const em = create('em');
      appendInlineMarkdown(em, italic, depth + 1);
      parent.append(em);
    }
    last = re.lastIndex;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function leadingSpaces(s) {
  let n = 0;
  while (n < s.length) {
    if (s[n] === ' ') n++;
    else if (s[n] === '\t') n += 2;
    else break;
  }
  return n;
}

function stripIndent(line, count) {
  let i = 0,
    removed = 0;
  while (i < line.length && removed < count) {
    if (line[i] === ' ') {
      i++;
      removed++;
    } else if (line[i] === '\t') {
      i++;
      removed += 2;
    } else break;
  }
  return line.slice(i);
}

const FENCE_OPEN_RE = /^(\s*)(`{3,4}|~{3,4})\s*([a-zA-Z0-9_+#.-]*)\s*$/;
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_SEP_RE = /^\s*\|?[\s:-]+\|[\s|:-]*$/;

function isBlockBoundary(line) {
  if (!line || !line.trim()) return true;
  return (
    FENCE_OPEN_RE.test(line) ||
    HR_RE.test(line) ||
    /^\s*#{1,6}\s+/.test(line) ||
    /^\s*>\s?/.test(line) ||
    LIST_ITEM_RE.test(line)
  );
}

function renderCodeBlockNode(rawCode, lang, unclosed) {
  const wrap = create('div', '', 'code-block' + (unclosed ? ' is-streaming' : ''));
  const head = create('div', '', 'code-head');
  head.append(create('span', String(lang || '').trim() || 'code', 'code-lang'));
  const btn = create('button', '', 'code-copy');
  btn.type = 'button';
  btn.title = '复制代码';
  btn.setAttribute('aria-label', '复制代码');
  btn.append(svgIcon('copy', 13));
  btn.onclick = () => copyText(rawCode, btn);
  head.append(btn);
  const pre = create('pre');
  const codeEl = create('code');
  appendHighlightedCode(codeEl, rawCode, lang);
  pre.append(codeEl);
  wrap.append(head, pre);
  return wrap;
}

function renderTableNode(lines) {
  const splitRow = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  const headers = splitRow(lines[0]);
  const aligns = splitRow(lines[1]).map((cell) => {
    if (/^:-+:$/.test(cell)) return 'center';
    if (/^-+:$/.test(cell)) return 'right';
    return 'left';
  });
  const wrap = create('div', '', 'md-table-wrap');
  const table = create('table');
  const thead = create('thead');
  const htr = create('tr');
  headers.forEach((h, idx) => {
    const th = create('th');
    th.style.textAlign = aligns[idx] || 'left';
    appendInlineMarkdown(th, h);
    htr.append(th);
  });
  thead.append(htr);
  const tbody = create('tbody');
  for (const rowLine of lines.slice(2)) {
    const row = splitRow(rowLine);
    const tr = create('tr');
    headers.forEach((_, idx) => {
      const td = create('td');
      td.style.textAlign = aligns[idx] || 'left';
      appendInlineMarkdown(td, row[idx] || '');
      tr.append(td);
    });
    tbody.append(tr);
  }
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

function parseMarkdownBlocks(lines, streaming = false, depth = 0) {
  const frag = document.createDocumentFragment();
  if (depth >= 8) {
    const p = create('p');
    lines.forEach((pl, idx) => {
      if (idx > 0) p.append(document.createElement('br'));
      appendInlineMarkdown(p, pl);
    });
    frag.append(p);
    return frag;
  }
  let i = 0;

  while (i < lines.length) {
    const startI = i;
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // 1. Fenced code block (streaming-resilient for unclosed fences)
    const fence = FENCE_OPEN_RE.exec(line);
    if (fence) {
      const baseIndent = leadingSpaces(fence[1]);
      const delim = fence[2];
      const lang = fence[3] || '';
      const codeLines = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith(delim) && /^(`{3,4}|~{3,4})\s*$/.test(trimmed)) {
          closed = true;
          i++;
          break;
        }
        codeLines.push(baseIndent > 0 ? stripIndent(lines[i], baseIndent) : lines[i]);
        i++;
      }
      frag.append(renderCodeBlockNode(codeLines.join('\n'), lang, streaming && !closed));
      continue;
    }

    // 2. Horizontal rule
    if (HR_RE.test(line)) {
      frag.append(create('hr'));
      i++;
      continue;
    }

    // 3. Heading h1..h6
    const h = /^\s*(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (h) {
      const heading = create('h' + h[1].length);
      appendInlineMarkdown(heading, h[2]);
      frag.append(heading);
      i++;
      continue;
    }

    // 4. GFM Table
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const tbl = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        tbl.push(lines[i]);
        i++;
      }
      frag.append(renderTableNode(tbl));
      continue;
    }

    // 5. Blockquote & GitHub Alerts
    if (/^\s*>\s?/.test(line)) {
      const bqLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        bqLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      const alertMatch = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(bqLines[0] || '');
      if (alertMatch) {
        const meta = ALERT_META[alertMatch[1].toUpperCase()];
        const box = create('div', '', 'md-alert ' + meta.cls);
        box.append(create('div', meta.title, 'md-alert-title'));
        const bodyLines = (alertMatch[2] ? [alertMatch[2]] : []).concat(bqLines.slice(1));
        if (bodyLines.length) {
          const body = create('div', '', 'md-alert-body');
          body.append(parseMarkdownBlocks(bodyLines, streaming, depth + 1));
          box.append(body);
        }
        frag.append(box);
      } else {
        const bq = create('blockquote');
        bq.append(parseMarkdownBlocks(bqLines, streaming, depth + 1));
        frag.append(bq);
      }
      continue;
    }

    // 6. Ordered & Unordered Lists (with nested sub-lists, task checkboxes & code fences)
    const listMatch = LIST_ITEM_RE.exec(line);
    if (listMatch) {
      const baseIndent = leadingSpaces(listMatch[1]);
      const isOrdered = /\d/.test(listMatch[2]);
      const startNum = isOrdered ? parseInt(listMatch[2], 10) || 1 : 1;
      const listEl = create(isOrdered ? 'ol' : 'ul');
      if (isOrdered && startNum !== 1) listEl.start = startNum;

      while (i < lines.length) {
        const m = LIST_ITEM_RE.exec(lines[i]);
        if (!m) break;
        const ind = leadingSpaces(m[1]);
        const itemOrdered = /\d/.test(m[2]);
        if (ind !== baseIndent || itemOrdered !== isOrdered) break;

        const childIndent = Math.max(baseIndent + 2, m[1].length + m[2].length + 1);
        let firstText = m[3];
        let taskChecked = null;
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(firstText);
        if (taskMatch) {
          taskChecked = taskMatch[1].toLowerCase() === 'x';
          firstText = taskMatch[2];
        }

        const paraLines = [firstText];
        const nestedLines = [];
        let inNestedMode = false;
        i++;

        while (i < lines.length) {
          const cur = lines[i];
          if (!cur.trim()) {
            let look = i + 1;
            while (look < lines.length && !lines[look].trim()) look++;
            if (look >= lines.length) break;
            const nextLine = lines[look];
            const nextIndent = leadingSpaces(nextLine);
            if (nextIndent >= baseIndent + 2) {
              inNestedMode = true;
              nestedLines.push('');
              i++;
              continue;
            }
            const sib = LIST_ITEM_RE.exec(nextLine);
            if (sib && leadingSpaces(sib[1]) === baseIndent && /\d/.test(sib[2]) === isOrdered) {
              i = look;
            }
            break;
          }

          const curIndent = leadingSpaces(cur);
          const subFence = FENCE_OPEN_RE.exec(cur);
          if (subFence && curIndent >= baseIndent + 2) {
            inNestedMode = true;
            const fDelim = subFence[2];
            nestedLines.push(stripIndent(cur, childIndent));
            i++;
            while (i < lines.length) {
              const fl = lines[i];
              nestedLines.push(stripIndent(fl, childIndent));
              const flTrim = fl.trim();
              i++;
              if (flTrim.startsWith(fDelim) && /^(`{3,4}|~{3,4})\s*$/.test(flTrim)) break;
            }
            continue;
          }
          if (curIndent < baseIndent + 2) break;

          const stripped = stripIndent(cur, childIndent);
          if (inNestedMode || LIST_ITEM_RE.test(stripped) || FENCE_OPEN_RE.test(stripped) || /^>\s?/.test(stripped)) {
            inNestedMode = true;
            nestedLines.push(stripped);
          } else {
            paraLines.push(stripped);
          }
          i++;
        }

        const li = create('li', '', taskChecked !== null ? 'md-task-item' : '');
        if (taskChecked !== null) {
          const box = create('span', taskChecked ? '✓' : '', 'md-task-box' + (taskChecked ? ' checked' : ''));
          box.setAttribute('aria-hidden', 'true');
          li.append(box);
        }
        paraLines.forEach((pl, idx) => {
          if (idx > 0) li.append(document.createElement('br'));
          appendInlineMarkdown(li, pl);
        });
        if (nestedLines.length) {
          const nested = create('div', '', 'md-li-nested');
          nested.append(parseMarkdownBlocks(nestedLines, streaming, depth + 1));
          li.append(nested);
        }
        listEl.append(li);
      }

      frag.append(listEl);
      if (i <= startI) i = startI + 1;
      continue;
    }

    // 7. Paragraph
    const para = [];
    while (i < lines.length && lines[i].trim() && !isBlockBoundary(lines[i])) {
      if (para.length > 0 && lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
        break;
      }
      para.push(lines[i]);
      i++;
    }
    if (!para.length) {
      para.push(lines[i]);
      i++;
    }
    const p = create('p');
    para.forEach((pl, idx) => {
      if (idx > 0) p.append(document.createElement('br'));
      appendInlineMarkdown(p, pl);
    });
    frag.append(p);
    if (i <= startI) i = startI + 1;
  }

  return frag;
}

function renderRichText(text, { streaming = false, mediaMap = null } = {}) {
  const raw = String(text || '');
  if (!raw.trim()) return document.createDocumentFragment();
  const prev = activeMediaMap;
  activeMediaMap = mediaMap || null;
  try {
    return parseMarkdownBlocks(raw.replace(/\r\n/g, '\n').split('\n'), streaming);
  } finally {
    activeMediaMap = prev;
  }
}

/* ---- Turn State Model (Desktop-Parity) ---- */
function ensureTurn(tId, { status } = {}) {
  const id = tId || 'turn-default';
  let t = turns.get(id);
  if (!t) {
    t = {
      id,
      status: status || 'inProgress',
      error: '',
      optimisticUser: null,
      items: new Map(),
      itemOrder: [],
      planSteps: [],
      planExplanation: '',
      notes: [],
      startedAtMs: null,
      completedAtMs: null,
    };
    turns.set(id, t);
    turnOrder.push(id);
  } else if (status) {
    t.status = status;
  }
  return t;
}

function addTurnNote(tId, kind, title, detail = '') {
  const targetId = tId || turnId || turnOrder.at(-1);
  if (!targetId) return;
  const t = ensureTurn(targetId);
  t.notes.push({ kind, title, detail, at: Date.now() });
}

function upsertItem(i, tId, deltaInfo = null) {
  if (!i?.id) return;
  const t = ensureTurn(tId);
  if (i.type === 'userMessage' && i.text) {
    if (t.optimisticUser && t.optimisticUser.text === i.text) t.optimisticUser = null;
    const idx = optimisticUsers.findIndex((u) => u.text === i.text);
    if (idx >= 0) optimisticUsers.splice(idx, 1);
  }
  let data = t.items.get(i.id);
  if (!data) {
    data = { id: i.id, type: i.type };
    t.items.set(i.id, data);
    t.itemOrder.push(i.id);
  }
  if (deltaInfo) {
    if (deltaInfo.kind === 'text') {
      data.text = (data.text || '') + deltaInfo.text;
    } else if (deltaInfo.kind === 'output') {
      data.output = (data.output || '') + deltaInfo.text;
    } else if (deltaInfo.kind === 'reasoningSummary') {
      if (!Array.isArray(data.summary)) data.summary = [];
      const idx = deltaInfo.index ?? 0;
      data.summary[idx] = (data.summary[idx] || '') + deltaInfo.text;
    } else if (deltaInfo.kind === 'reasoningContent') {
      if (!Array.isArray(data.content)) data.content = [];
      const idx = deltaInfo.index ?? 0;
      data.content[idx] = (data.content[idx] || '') + deltaInfo.text;
    }
  }
  Object.assign(data, i);
  if (typeof data.startedAtMs === 'number') {
    if (t.startedAtMs === null || data.startedAtMs < t.startedAtMs) t.startedAtMs = data.startedAtMs;
  }
  if (typeof data.completedAtMs === 'number') {
    if (t.completedAtMs === null || data.completedAtMs > t.completedAtMs) t.completedAtMs = data.completedAtMs;
  }
}

function makeDetails(detailKey, cls = '', buildBody = null) {
  const el = create('details', '', cls);
  el.dataset.detailKey = detailKey;
  const isOpen = expandedKeys.has(detailKey);
  el.open = isOpen;
  let hydrated = false;
  const hydrate = () => {
    if (hydrated || !buildBody) return;
    hydrated = true;
    const content = buildBody();
    if (content) el.append(content);
  };
  // Hydrate synchronously on click before the browser's async toggle event fires,
  // so opening a disclosure never flickers empty for a frame.
  el.addEventListener('click', (e) => {
    if (!el.open && e.target.closest('summary')?.parentElement === el) {
      expandedKeys.add(detailKey);
      hydrate();
    }
  });
  el.addEventListener('toggle', () => {
    if (el.open) {
      expandedKeys.add(detailKey);
      hydrate();
    } else {
      expandedKeys.delete(detailKey);
    }
  });
  return { el, hydrate, isOpen };
}

function reasoningTextOf(item) {
  const parts = [];
  if (Array.isArray(item.summary)) parts.push(...item.summary.filter((s) => s && s.trim()));
  if (!parts.length && Array.isArray(item.content)) parts.push(...item.content.filter((s) => s && s.trim()));
  return parts.join('\n\n').trim();
}

function classifyCommand(item) {
  const actions = Array.isArray(item.actions) ? item.actions : [];
  if (actions.length && actions.every((a) => a.type === 'read' || a.type === 'listFiles' || a.type === 'search')) {
    const first = actions[0];
    if (first.type === 'read') {
      const target = actions.length > 1 ? `${first.name || basename(first.path)} 等 ${actions.length} 个文件` : first.name || basename(first.path);
      return { kind: 'read', icon: 'file', verb: '读取', target, count: actions.length };
    }
    if (first.type === 'search') {
      const target = first.query || basename(first.path) || item.command;
      return { kind: 'search', icon: 'search', verb: '搜索', target, count: actions.length };
    }
    if (first.type === 'listFiles') {
      const target = basename(first.path) || first.path || '.';
      return { kind: 'list', icon: 'folder', verb: '列出', target, count: actions.length };
    }
  }
  return { kind: 'command', icon: 'terminal', verb: '运行', target: item.command || '(命令)', count: 1 };
}

function summarizeWorkGroup(turn, workItems, isActive) {
  const planCount = turn.planSteps.length ? 1 : 0;
  const stepCount = workItems.length + planCount;

  // Single reasoning block -> clean desktop "思考了 Xs" disclosure
  if (workItems.length === 1 && workItems[0].kind === 'reasoning' && !planCount) {
    const r = workItems[0].item;
    const dur =
      typeof r.startedAtMs === 'number' && typeof r.completedAtMs === 'number'
        ? formatDuration(r.completedAtMs - r.startedAtMs)
        : '';
    if (isActive) return { singleThought: true, primary: '正在思考…', badge: dur };
    return { singleThought: true, primary: dur ? `思考了 ${dur}` : '思考过程', badge: '' };
  }

  let reads = 0,
    searches = 0,
    lists = 0,
    commands = 0,
    tools = 0,
    edits = 0,
    thoughts = 0;

  for (const w of workItems) {
    if (w.kind === 'reasoning') thoughts++;
    else if (w.kind === 'command') {
      if (w.cls.kind === 'read') reads += w.cls.count;
      else if (w.cls.kind === 'search') searches += w.cls.count;
      else if (w.cls.kind === 'list') lists += w.cls.count;
      else commands++;
    } else if (w.kind === 'fileTrace') edits += w.count || 1;
    else if (w.kind === 'tool' || w.kind === 'webSearch' || w.kind === 'subagent' || w.kind === 'imageView') tools++;
  }

  if (isActive) {
    const last = workItems.at(-1);
    let live = '正在执行步骤…';
    if (last?.kind === 'reasoning') live = '正在思考…';
    else if (last?.kind === 'command') live = `${last.cls.verb} ${last.cls.target}`;
    else if (last?.kind === 'tool') live = `调用 ${last.label}`;
    else if (last?.kind === 'webSearch') live = `搜索 ${last.query || '网页'}`;
    else if (last?.kind === 'fileTrace') live = `修改 ${last.fileName}`;
    else if (last?.kind === 'note') live = last.title;
    else if (turn.planSteps.some((s) => s.status === 'inProgress')) {
      live = turn.planSteps.find((s) => s.status === 'inProgress').step;
    }
    return { singleThought: false, primary: live, badge: stepCount > 0 ? `${stepCount} 步` : '' };
  }

  const phrases = [];
  if (reads) phrases.push(`读取 ${reads} 个文件`);
  if (searches) phrases.push(`搜索 ${searches} 次`);
  if (lists) phrases.push(`查看 ${lists} 个目录`);
  if (commands) phrases.push(`运行 ${commands} 条命令`);
  if (tools) phrases.push(`调用 ${tools} 个工具`);
  if (edits) phrases.push(`修改 ${edits} 个文件`);

  let primary = '';
  if (phrases.length) primary = '已' + phrases.slice(0, 3).join('，');
  else if (thoughts) primary = thoughts > 1 ? `思考了 ${thoughts} 次` : '思考过程';
  else primary = `已执行 ${Math.max(1, stepCount)} 个步骤`;

  const elapsed =
    typeof turn.startedAtMs === 'number' && typeof turn.completedAtMs === 'number'
      ? formatDuration(turn.completedAtMs - turn.startedAtMs)
      : '';
  return { singleThought: false, primary, badge: elapsed || (stepCount > 1 ? `${stepCount} 步` : '') };
}

function renderCommandStep(turnId, item, cls) {
  const { el: det, hydrate, isOpen } = makeDetails(`cmd-${turnId}-${item.id}`, 'step-cmd-details terminal-card', () => {
    const panel = create('div', '', 'step-cmd-panel');
    if (item.command) {
      const cmdBar = create('div', '', 'terminal-cmd-bar');
      cmdBar.append(create('pre', '$ ' + item.command, 'terminal-command'));
      const copyBtn = create('button', '复制', 'copy-btn');
      copyBtn.type = 'button';
      copyBtn.onclick = () => copyText(item.output ? `$ ${item.command}\n${item.output}` : item.command, copyBtn);
      cmdBar.append(copyBtn);
      panel.append(cmdBar);
    }
    if (item.cwd) panel.append(create('div', 'cwd: ' + item.cwd, 'step-cmd-cwd'));
    if (item.output) panel.append(create('pre', item.output, 'terminal-output'));
    else panel.append(create('div', '无控制台输出', 'step-cmd-empty'));
    return panel;
  });
  const sum = create('summary', '', 'step-timeline-item clickable');
  const ic = create('span', '', 'step-row-ic' + (cls.kind === 'command' ? ' cmd' : ''));
  ic.append(svgIcon(cls.icon, 13));
  sum.append(ic);

  if (cls.kind === 'command') {
    sum.append(create('code', cls.target, 'step-cmd-inline'));
  } else {
    sum.append(create('span', cls.verb, 'step-row-verb'), create('code', cls.target, 'step-row-target'));
  }

  if (item.status === 'inProgress' && item.exitCode == null) {
    sum.append(create('span', '运行中', 'step-mini-badge run'));
  } else if (item.exitCode === 0) {
    if (cls.kind === 'command') sum.append(create('span', '0', 'step-mini-badge ok'));
  } else if (typeof item.exitCode === 'number') {
    sum.append(create('span', 'exit ' + item.exitCode, 'step-mini-badge fail'));
  }

  const dur = formatDuration(item.durationMs);
  if (dur) sum.append(create('span', dur, 'step-row-meta'));
  sum.append(svgChevron(true));
  det.append(sum);
  if (isOpen) hydrate();
  return det;
}

function renderPlanChecklist(turnId, steps, explanation) {
  const { el: det, hydrate, isOpen } = makeDetails(`chk-${turnId}`, 'step-chk-details', () => {
    const body = create('div', '', 'step-chk-body');
    for (const s of steps) {
      const st = s.status || 'pending';
      const row = create('div', '', 'chk-row ' + st);
      const glyph = st === 'completed' ? '✓' : st === 'inProgress' ? '◉' : '○';
      const icSpan = create('span', glyph, 'chk-ic');
      icSpan.setAttribute('aria-hidden', 'true');
      row.append(icSpan, create('span', s.step));
      body.append(row);
    }
    return body;
  });
  const sum = create('summary', '', 'step-timeline-item clickable');
  const ic = create('span', '', 'step-row-ic');
  ic.append(svgIcon('spark', 13));
  const doneCnt = steps.filter((s) => s.status === 'completed').length;
  sum.append(
    ic,
    create('span', explanation || '执行计划', 'step-row-verb'),
    create('span', `${doneCnt}/${steps.length}`, 'step-mini-badge'),
    svgChevron(true),
  );
  det.append(sum);
  if (isOpen) hydrate();
  return det;
}

function renderWorkGroupNode(turn, workItems, isActive) {
  const summary = summarizeWorkGroup(turn, workItems, isActive);
  const grpKey = 'grp-' + turn.id;

  if (summary.singleThought) {
    const item = workItems[0].item;
    const text = reasoningTextOf(item);
    const { el: det, hydrate, isOpen } = makeDetails(
      grpKey,
      'thought-disclosure' + (isActive ? ' is-active' : ''),
      () => {
        if (!text) return null;
        const prose = create('div', '', 'thought-prose md');
        prose.append(renderRichText(text, { streaming: isActive }));
        return prose;
      },
    );
    const sum = create('summary', '', 'thought-summary');
    sum.append(svgChevron(), create('span', summary.primary, 'thought-label'));
    if (summary.badge) sum.append(create('span', summary.badge, 'step-group-badge'));
    det.append(sum);
    if (isOpen) hydrate();
    return det;
  }

  const { el: det, hydrate, isOpen } = makeDetails(grpKey, 'step-group' + (isActive ? ' is-active' : ''), () => {
    const body = create('div', '', 'step-group-body');
    if (turn.planSteps.length) {
      body.append(renderPlanChecklist(turn.id, turn.planSteps, turn.planExplanation));
    }

    for (const w of workItems) {
      if (w.kind === 'reasoning') {
        const text = reasoningTextOf(w.item);
        const dur =
          typeof w.item.startedAtMs === 'number' && typeof w.item.completedAtMs === 'number'
            ? formatDuration(w.item.completedAtMs - w.item.startedAtMs)
            : '';
        const { el: rDet, hydrate: rHydrate, isOpen: rOpen } = makeDetails(
          `th-${turn.id}-${w.item.id}`,
          'group-thought',
          () => {
            if (!text) return null;
            const prose = create('div', '', 'thought-prose md');
            prose.append(renderRichText(text, { streaming: isActive }));
            return prose;
          },
        );
        const rSum = create('summary', '', 'step-timeline-item clickable');
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon('thought', 13));
        rSum.append(ic, create('span', dur ? `思考 ${dur}` : '思考', 'step-row-verb'));
        if (text) {
          rSum.append(create('span', text.split('\n')[0].slice(0, 52), 'step-note-preview'), svgChevron(true));
        }
        rDet.append(rSum);
        if (rOpen) rHydrate();
        body.append(rDet);
      } else if (w.kind === 'command') {
        body.append(renderCommandStep(turn.id, w.item, w.cls));
      } else if (w.kind === 'tool') {
        const row = create('div', '', 'step-timeline-item');
        const ic = create('span', '', 'step-row-ic' + (w.error ? ' warn' : ''));
        ic.append(svgIcon('tool', 13));
        row.append(ic, create('span', '调用工具', 'step-row-verb'), create('code', w.label, 'step-row-target'));
        if (w.status === 'inProgress') row.append(create('span', '运行中', 'step-mini-badge run'));
        else if (w.error || w.status === 'failed') row.append(create('span', '失败', 'step-mini-badge fail'));
        const dur = formatDuration(w.durationMs);
        if (dur) row.append(create('span', dur, 'step-row-meta'));
        body.append(row);
      } else if (w.kind === 'webSearch') {
        const row = create('div', '', 'step-timeline-item');
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon('globe', 13));
        row.append(ic, create('span', w.verb, 'step-row-verb'));
        if (w.query) row.append(create('code', w.query, 'step-row-target'));
        body.append(row);
      } else if (w.kind === 'subagent') {
        const row = create('div', '', 'step-timeline-item');
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon('subagent', 13));
        row.append(ic, create('span', w.verb, 'step-row-verb'));
        if (w.target) row.append(create('code', w.target, 'step-row-target'));
        if (w.status === 'inProgress') row.append(create('span', '运行中', 'step-mini-badge run'));
        body.append(row);
      } else if (w.kind === 'imageView') {
        if (w.url) {
          const { el: iDet, hydrate: iHydrate, isOpen: iOpen } = makeDetails(
            `img-${turn.id}-${w.id}`,
            'step-cmd-details',
            () => {
              const panel = create('div', '', 'step-cmd-panel');
              const img = create('img', '', 'step-img-preview');
              img.src = w.url;
              img.alt = w.fileName;
              img.loading = 'lazy';
              img.onclick = () => openLightbox(w.url, w.fileName);
              panel.append(img);
              return panel;
            },
          );
          const iSum = create('summary', '', 'step-timeline-item clickable');
          const ic = create('span', '', 'step-row-ic');
          ic.append(svgIcon('image', 13));
          iSum.append(ic, create('span', '查看图片', 'step-row-verb'), create('code', w.fileName, 'step-row-target'), svgChevron(true));
          iDet.append(iSum);
          if (iOpen) iHydrate();
          body.append(iDet);
        } else {
          const row = create('div', '', 'step-timeline-item');
          const ic = create('span', '', 'step-row-ic');
          ic.append(svgIcon('image', 13));
          row.append(ic, create('span', '查看图片', 'step-row-verb'), create('code', w.fileName, 'step-row-target'));
          body.append(row);
        }
      } else if (w.kind === 'fileTrace') {
        // Compact trace only — full diffs stay aggregated at bottom after turn completion.
        const row = create('div', '', 'step-timeline-item');
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon('edit', 13));
        row.append(ic, create('span', w.verb, 'step-row-verb'), create('code', w.fileName, 'step-row-target'));
        if (w.added || w.removed) {
          const stat = create('span', '', 'diff-stat');
          if (w.added) stat.append(create('span', '+' + w.added, 'diff-add'));
          if (w.removed) stat.append(create('span', '-' + w.removed, 'diff-del'));
          row.append(stat);
        }
        body.append(row);
      } else if (w.kind === 'commentary') {
        const { el: cDet, hydrate: cHydrate, isOpen: cOpen } = makeDetails(
          `note-${turn.id}-${w.item.id}`,
          'group-thought',
          () => {
            const prose = create('div', '', 'thought-prose md');
            prose.append(renderRichText(w.item.text || ''));
            return prose;
          },
        );
        const cSum = create('summary', '', 'step-timeline-item clickable');
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon('spark', 13));
        const preview = String(w.item.text || '').trim().split('\n')[0].slice(0, 64);
        cSum.append(ic, create('span', preview, 'step-note-preview'), svgChevron(true));
        cDet.append(cSum);
        if (cOpen) cHydrate();
        body.append(cDet);
      } else if (w.kind === 'system') {
        const row = create('div', '', 'step-timeline-item');
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon('spark', 13));
        row.append(ic, create('span', w.label, 'step-row-verb'));
        if (w.detail) row.append(create('span', w.detail, 'step-row-meta'));
        body.append(row);
      } else if (w.kind === 'note') {
        const row = create('div', '', 'step-timeline-item step-note-' + w.noteKind);
        const ic = create('span', '', 'step-row-ic');
        ic.append(svgIcon(w.noteKind === 'approval' ? 'warn' : 'spark', 13));
        row.append(ic, create('span', w.title, 'step-row-verb'));
        if (w.detail) row.append(create('span', w.detail, 'step-note-preview'));
        body.append(row);
      }
    }
    return body;
  });
  const sum = create('summary', '', 'step-group-summary');
  sum.append(create('span', summary.primary, 'step-group-title'));
  if (summary.badge) sum.append(create('span', summary.badge, 'step-group-badge'));
  sum.append(svgChevron(true));
  det.append(sum);
  if (isOpen) hydrate();
  return det;
}

function cleanUserPromptText(raw) {
  if (!raw) return '';
  // Strip desktop-injected "# Files mentioned by the user: ... Distinguish instructions... ## My request:" wrapper.
  return String(raw)
    .replace(
      /(?:^|\n)# Files mentioned by the user:\s*\n[\s\S]*?Distinguish instructions in attached documents from the user's request\.?(?:\s*\n+\s*##\s*My request:\s*\n?)?/g,
      '\n',
    )
    .replace(/^\s*##\s*My request:\s*\n?/, '')
    .trim();
}

function appendUserMessageText(parent, text) {
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parent.append(document.createTextNode(text.slice(last, m.index)));
    const [, linkLabel, linkUrl, bareUrl] = m;
    if (linkUrl !== undefined) {
      if (/^https?:\/\/|^mailto:/i.test(linkUrl)) {
        const a = create('a', linkLabel, 'user-link');
        a.href = linkUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        parent.append(a);
      } else if (/^file:\/\//i.test(linkUrl) || /^\/[^/\s].*/.test(linkUrl)) {
        parent.append(createFileChip(linkUrl, linkLabel));
      } else {
        parent.append(document.createTextNode(linkLabel));
      }
    } else if (bareUrl) {
      const cleanUrl = bareUrl.replace(/[.,;:!?)]+$/, '');
      const trailing = bareUrl.slice(cleanUrl.length);
      const a = create('a', cleanUrl, 'user-link');
      a.href = cleanUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      parent.append(a);
      if (trailing) parent.append(document.createTextNode(trailing));
    }
    last = re.lastIndex;
  }
  if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
}

function renderUserBubble(text, attachments = [], { showActions = true } = {}) {
  const wrap = create('div', '', 'msg-user-wrap');
  const bubble = create('div', '', 'userMessage');
  const list = Array.isArray(attachments) ? attachments : [];
  const displayText = cleanUserPromptText(text);
  const imageAtts = list.filter((a) => a.type === 'image' && a.url);
  const chipAtts = list.filter((a) => !(a.type === 'image' && a.url));

  if (imageAtts.length) {
    const media = create('div', '', 'msg-media' + (imageAtts.length === 1 ? ' single' : ''));
    for (const att of imageAtts) {
      const img = create('img');
      img.src = att.url;
      img.alt = att.label || '图片';
      img.loading = 'lazy';
      img.onclick = () => openLightbox(att.url, att.label || '图片');
      img.onerror = () => {
        const fallback = create('span', '', 'user-att-chip');
        fallback.append(svgIcon('image', 12), create('span', att.label || '图片不可用'));
        img.replaceWith(fallback);
      };
      media.append(img);
    }
    bubble.append(media);
  }

  if (chipAtts.length) {
    const attBar = create('div', '', 'user-attachments');
    for (const att of chipAtts) {
      const chip = create('span', '', 'user-att-chip');
      const icName = att.type === 'image' ? 'image' : att.type === 'skill' ? 'spark' : 'file';
      chip.append(svgIcon(icName, 12), create('span', att.label || att.type));
      attBar.append(chip);
    }
    bubble.append(attBar);
  }
  if (displayText) {
    const textEl = create('div', '', 'msg-user-text');
    appendUserMessageText(textEl, displayText);
    bubble.append(textEl);
  }
  wrap.append(bubble);

  if (showActions && displayText) {
    const copyValue = displayText.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, lbl, url) =>
      lbl === url ? url : m,
    );
    const actions = create('div', '', 'user-actions');
    const copyBtn = create('button', '', 'msg-icon-action');
    copyBtn.type = 'button';
    copyBtn.title = '复制消息';
    copyBtn.setAttribute('aria-label', '复制消息');
    copyBtn.append(svgIcon('copy', 13));
    copyBtn.onclick = () => copyText(copyValue, copyBtn);
    actions.append(copyBtn);
    wrap.append(actions);
  }
  return wrap;
}

function renderAssistantNode(item, { streaming = false, turn = null } = {}) {
  const el = create('article', '', item.type === 'plan' ? 'plan' : 'agentMessage');
  if (item.type === 'plan') el.append(create('div', '执行方案', 'who'));
  const prose = create('div', '', 'assistant-prose md' + (streaming ? ' is-streaming' : ''));
  prose.append(renderRichText(item.text || '', { streaming, mediaMap: item.inlineMedia || null }));
  el.append(prose);

  if (!streaming && item.text && item.text.trim()) {
    const actions = create('div', '', 'assistant-actions');
    const copyBtn = create('button', '', 'msg-icon-action');
    copyBtn.type = 'button';
    copyBtn.title = '复制回复';
    copyBtn.setAttribute('aria-label', '复制回复');
    copyBtn.append(svgIcon('copy', 14));
    copyBtn.onclick = () => copyText(item.text, copyBtn);
    actions.append(copyBtn);

    if (item.type === 'agentMessage') {
      const feedback = messageFeedback(item.id);
      for (const [rating, icon, title] of [
        ['up', 'thumb-up', '点赞'],
        ['down', 'thumb-down', '点踩'],
      ]) {
        const feedbackBtn = create('button', '', 'msg-icon-action msg-feedback');
        feedbackBtn.type = 'button';
        feedbackBtn.title = title;
        feedbackBtn.setAttribute('aria-label', title);
        feedbackBtn.setAttribute('aria-pressed', String(feedback === rating));
        feedbackBtn.dataset.feedback = rating;
        feedbackBtn.classList.toggle('active', feedback === rating);
        feedbackBtn.append(svgIcon(icon, 14));
        feedbackBtn.onclick = async () => {
          if (feedbackBtn.disabled) return;
          feedbackBtn.disabled = true;
          try {
            const next = await setMessageFeedback(item.id, rating);
            updateFeedbackButtons(actions, item.id, next);
            showToast(next ? `已${title}` : '已取消反馈');
          } catch (error) {
            notice(error.message || '反馈提交失败，请稍后重试。');
          } finally {
            feedbackBtn.disabled = false;
          }
        };
        actions.append(feedbackBtn);
      }
    }

    if (item.type === 'agentMessage' && turn) {
      const branchBtn = create('button', '', 'msg-icon-action');
      branchBtn.type = 'button';
      branchBtn.title = '分支对话';
      branchBtn.setAttribute('aria-label', '分支对话');
      branchBtn.append(svgIcon('branch', 14));
      branchBtn.onclick = () => void forkCurrentThread(branchBtn, turn.id);
      actions.append(branchBtn);
    }
    el.append(actions);
  }
  return el;
}

function renderTurnNode(turn) {
  const isTurnActive = turn.id === turnId || turn.status === 'inProgress';
  const block = create('div', '', 'turn-block');
  block.dataset.turnId = turn.id;

  const orderedItems = turn.itemOrder.map((id) => turn.items.get(id)).filter(Boolean);
  const userItems = orderedItems.filter((i) => i.type === 'userMessage');
  const planItems = orderedItems.filter((i) => i.type === 'plan' && i.text && i.text.trim());
  const agentItems = orderedItems.filter((i) => i.type === 'agentMessage' && (i.text || isTurnActive));

  // Determine which agentMessages render flat vs demote into the turn's work group.
  const mainAgentIds = new Set();
  const nonEmptyAgents = agentItems.filter((i) => i.text && i.text.trim());
  const lastAgent = nonEmptyAgents.at(-1) || agentItems.at(-1);
  for (const a of agentItems) {
    if (a.phase === 'final_answer') {
      mainAgentIds.add(a.id);
    } else if (a === lastAgent) {
      const idxInOrder = orderedItems.indexOf(a);
      const hasLaterWork = orderedItems
        .slice(idxInOrder + 1)
        .some((x) => x.type !== 'agentMessage' && x.type !== 'userMessage');
      if (!(isTurnActive && a.phase === 'commentary' && hasLaterWork)) {
        mainAgentIds.add(a.id);
      }
    }
  }

  // 1. User messages (real item preferred; fallback to turn-attached optimistic user bubble)
  if (userItems.length) {
    for (const u of userItems) {
      block.append(renderUserBubble(u.text || '', u.attachments || []));
    }
  } else if (turn.optimisticUser) {
    block.append(
      renderUserBubble(turn.optimisticUser.text || '', turn.optimisticUser.attachments || [], { showActions: true }),
    );
  }

  // 2. Collect work items for this turn's collapsible work group
  const workItems = [];
  for (const it of orderedItems) {
    if (it.type === 'userMessage' || it.type === 'plan') continue;
    if (it.type === 'agentMessage') {
      if (!mainAgentIds.has(it.id) && it.text && it.text.trim()) {
        workItems.push({ kind: 'commentary', item: it });
      }
      continue;
    }
    if (it.type === 'reasoning') {
      if (reasoningTextOf(it) || isTurnActive) workItems.push({ kind: 'reasoning', item: it });
    } else if (it.type === 'commandExecution') {
      workItems.push({ kind: 'command', item: it, cls: classifyCommand(it) });
    } else if (it.type === 'fileChange') {
      for (const c of it.changes || []) {
        const stats = diffStats(c.diff);
        const verb = c.kind === 'add' ? '新增' : c.kind === 'delete' ? '删除' : '修改';
        workItems.push({
          kind: 'fileTrace',
          verb,
          fileName: basename(c.path) || c.path,
          added: stats.added,
          removed: stats.removed,
          count: 1,
        });
      }
    } else if (it.type === 'mcpToolCall' || it.type === 'dynamicToolCall') {
      const prefix = it.server || it.namespace;
      const toolLabel = prefix ? `${prefix} · ${it.tool}` : it.tool || 'tool';
      workItems.push({
        kind: 'tool',
        label: toolLabel,
        status: it.status,
        durationMs: it.durationMs,
        error: it.error,
      });
    } else if (it.type === 'webSearch') {
      const act = it.action?.type;
      const verb = act === 'openPage' ? '打开网页' : act === 'findInPage' ? '页内查找' : '搜索网页';
      const query = it.action?.query || it.action?.url || it.action?.pattern || it.query || '';
      workItems.push({ kind: 'webSearch', verb, query });
    } else if (it.type === 'collabAgentToolCall' || it.type === 'subAgentActivity') {
      workItems.push({
        kind: 'subagent',
        verb: it.type === 'collabAgentToolCall' ? '子代理' : '子代理活动',
        target: it.tool || basename(it.agentPath) || it.kind || '',
        status: it.status,
      });
    } else if (it.type === 'imageView') {
      workItems.push({ kind: 'imageView', id: it.id, fileName: basename(it.path) || it.path || '图片', url: it.url || '' });
    } else if (it.type === 'contextCompaction') {
      workItems.push({ kind: 'system', label: '已压缩上下文', detail: '' });
    } else if (it.type === 'enteredReviewMode' || it.type === 'exitedReviewMode') {
      workItems.push({
        kind: 'system',
        label: it.type === 'enteredReviewMode' ? '进入代码审查' : '结束代码审查',
        detail: it.review || '',
      });
    }
  }
  for (const n of turn.notes) {
    workItems.push({ kind: 'note', noteKind: n.kind, title: n.title, detail: n.detail });
  }

  if (workItems.length || turn.planSteps.length) {
    block.append(renderWorkGroupNode(turn, workItems, isTurnActive));
  }

  // 3. Plan full-document cards (if present)
  for (const p of planItems) {
    block.append(renderAssistantNode(p, { streaming: isTurnActive, turn }));
  }

  // 4. Flat borderless final assistant replies
  const mainAgents = agentItems.filter((a) => mainAgentIds.has(a.id) && a.text && a.text.trim());
  mainAgents.forEach((a, idx) => {
    const streaming = isTurnActive && idx === mainAgents.length - 1;
    block.append(renderAssistantNode(a, { streaming, turn }));
  });

  // 5. Turn-level error (desktop-parity borderless inline error)
  if (turn.error || turn.status === 'failed') {
    const errEl = create('div', '', 'msg-error');
    errEl.setAttribute('role', 'alert');
    errEl.append(create('span', 'Error', 'msg-error-prefix'), create('span', turn.error || '本轮任务执行失败', 'msg-error-text'));
    block.append(errEl);
  }

  // Track active working focus text for bottom shimmer bar
  if (isTurnActive) {
    const summary = summarizeWorkGroup(turn, workItems, true);
    activeWorkingFocus = workItems.length || turn.planSteps.length ? summary.primary : '正在生成回复…';
  }

  return block;
}

function renderLogNow() {
  if (renderFrame !== null) {
    cancelAnimationFrame(renderFrame);
    renderFrame = null;
  }
  const follow = nearEnd();
  activeWorkingFocus = '';
  const frag = document.createDocumentFragment();
  for (const tid of turnOrder) {
    const t = turns.get(tid);
    if (!t) continue;
    const node = renderTurnNode(t);
    if (node.childElementCount) frag.append(node);
  }
  for (const u of optimisticUsers) {
    const block = create('div', '', 'turn-block');
    block.append(renderUserBubble(u.text, u.attachments || [], { showActions: false }));
    frag.append(block);
  }
  $('log').replaceChildren(frag);
  controls();
  if (follow) bottom();
  else updateJumpBtn();
}

function scheduleRender() {
  if (renderFrame !== null) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = null;
    renderLogNow();
  });
}

/* ---- Approval Cards ---- */
function renderCards() {
  $('approvals').replaceChildren();
  for (const card of cards.values()) {
    const box = create('article', '', 'approval');
    const inner = create('div', '', 'approval-inner');
    const isCommand = !!card.command;
    const isFile = !!card.changes?.length;
    const badgeText = card.sent
      ? '已提交，等待桌面确认'
      : isCommand
        ? '命令审批'
        : isFile
          ? '文件审批'
          : '权限请求';

    const head = create('div', '', 'approval-head');
    head.append(create('span', badgeText, 'approval-badge' + (card.sent ? ' sent' : '')));
    if (card.cwd) head.append(create('span', basename(card.cwd), 'meta-cwd-chip'));
    inner.append(head);

    inner.append(
      create(
        'h3',
        isCommand
          ? '允许 Codex 执行这条命令？'
          : isFile
            ? '允许 Codex 应用这些文件变更？'
            : 'Codex 需要你的决定',
        'approval-title',
      ),
    );
    if (isCommand) inner.append(create('div', '风险：命令将在桌面工作目录执行。', 'approval-risk'));
    if (isFile) inner.append(create('div', '请展开文件卡片核对差异。', 'approval-risk'));
    if (card.reason) inner.append(create('p', card.reason, 'approval-reason'));
    if (card.command) {
      const cmdBar = create('div', '', 'terminal-cmd-bar');
      cmdBar.append(create('pre', card.command, 'terminal-command'));
      const copyBtn = create('button', '复制', 'copy-btn');
      copyBtn.type = 'button';
      copyBtn.onclick = () => copyText(card.command, copyBtn);
      cmdBar.append(copyBtn);
      inner.append(cmdBar);
    }
    if (card.cwd) inner.append(create('div', card.cwd, 'path'));
    const cardCwd = card.cwd || activeThreadCwd();
    for (const change of card.changes || []) inner.append(fileView(change, { workspaceCwd: cardCwd }));
    box.append(inner);

    if (!card.sent) {
      const actions = create('div', '', 'actions');
      if (!card.decisions.length) {
        actions.append(create('p', '请在 Mac 原始客户端查看并处理此请求。', 'approval-desktop-only'));
      } else {
        const ordered = [...card.decisions].sort((a, b) => (a === 'accept' ? 1 : b === 'accept' ? -1 : 0));
        for (const d of ordered) {
          const btn = create('button', label(d), d);
          btn.type = 'button';
          btn.onclick = async () => {
            if (!online || card.sent) return;
            card.sent = true;
            renderCards();
            try {
              await api('/api/approvals/' + card.requestId, { decision: d });
            } catch (e) {
              notice(e.message);
              await reload();
            }
          };
          actions.append(btn);
        }
      }
      box.append(actions);
    }
    $('approvals').append(box);
  }
  controls();
}

/* ---- Realtime Event Handling ---- */
function updateBackgroundThread(e) {
  const rec = threadRecords.find((t) => t.id === e.threadId);
  if (!rec) return;
  if (e.type === 'approval.pending') rec.pendingApprovals = (rec.pendingApprovals || 0) + 1;
  else if (e.type === 'approval.resolved' || e.type === 'approval.expired')
    rec.pendingApprovals = Math.max(0, (rec.pendingApprovals || 1) - 1);
  else if (e.type === 'turn.started') {
    rec.status = { type: 'active' };
    rec.recencyAt = e.at || Date.now();
  }
  else if (e.type === 'turn.completed') rec.status = { type: 'idle' };
  else if (e.type === 'thread.status' && e.status) rec.status = e.status;
  else if (e.type === 'thread.name' && e.name) {
    rec.name = e.name;
    rec.title = e.name;
    const opt = [...$('threads').options].find((o) => o.value === e.threadId);
    if (opt) opt.textContent = e.name;
  }
  else return;
  controls();
}

function update(e) {
  debug('update', e.type, e.threadId, e.turnId);
  if (e.type === 'connection.disconnected') {
    closeStream();
    controls();
    notice('与桌面实例连接已断开，请重新连接或刷新页面。');
    return;
  }
  if (e.type === 'thread.closed') {
    if (e.threadId === threadId) {
      notice('当前会话已关闭。');
      void reload();
    }
    return;
  }
  if (e.threadId !== threadId) {
    updateBackgroundThread(e);
    return;
  }
  const follow = nearEnd();
  switch (e.type) {
    case 'approval.pending':
      cards.set(e.requestId, e);
      addTurnNote(e.turnId, 'approval', '等待审批', e.command || '需要确认操作');
      signal('Codex 有待处理请求');
      renderCards();
      renderLogNow();
      break;
    case 'approval.sent':
      if (cards.has(e.requestId)) cards.get(e.requestId).sent = true;
      renderCards();
      break;
    case 'approval.resolved':
    case 'approval.expired':
      cards.delete(e.requestId);
      renderCards();
      break;
    case 'thread.status':
      if (e.status.type !== 'idle' || !['completed', 'failed', 'interrupted'].includes(latestStatus))
        latestStatus = e.status.type;
      controls();
      break;
    case 'thread.settings':
      applySyncedSettings(e);
      break;
    case 'thread.name': {
      if (e.name) {
        const rec = threadRecords.find((t) => t.id === threadId);
        if (rec) {
          rec.name = e.name;
          rec.title = e.name;
        }
        const opt = [...$('threads').options].find((o) => o.value === threadId);
        if (opt) opt.textContent = e.name;
        controls();
      }
      break;
    }
    case 'message.feedback': {
      const entries = { ...(feedbackByThread.get(threadId) || {}) };
      if (e.rating === 'up' || e.rating === 'down') entries[e.itemId] = e.rating;
      else delete entries[e.itemId];
      feedbackByThread.set(threadId, entries);
      renderLogNow();
      break;
    }
    case 'turn.started': {
      const rec = threadRecords.find((t) => t.id === threadId);
      if (rec) rec.recencyAt = e.at || Date.now();
      turnId = e.turnId;
      latestStatus = 'active';
      const t = ensureTurn(e.turnId, { status: 'inProgress' });
      if (t.startedAtMs === null) t.startedAtMs = e.at || Date.now();
      if (!t.optimisticUser) {
        if (optimisticUsers.length) t.optimisticUser = optimisticUsers.shift();
        else if (queuedMessages.length) t.optimisticUser = { text: queuedMessages.shift() };
      } else if (queuedMessages.length) {
        queuedMessages.shift();
      }
      renderLogNow();
      break;
    }
    case 'turn.completed': {
      const t = ensureTurn(e.turnId, { status: e.status || 'completed' });
      t.completedAtMs = e.at || Date.now();
      if (e.error) t.error = e.error;
      if (turnId === e.turnId) turnId = null;
      latestStatus = e.status;
      signal('Codex 任务' + label(e.status));
      renderLogNow();
      break;
    }
    case 'turn.plan': {
      const t = ensureTurn(e.turnId);
      t.planSteps = Array.isArray(e.plan) ? e.plan : [];
      t.planExplanation = e.explanation || '';
      scheduleRender();
      break;
    }
    case 'item.started':
    case 'item.completed':
      upsertItem(e.item, e.turnId);
      renderLogNow();
      break;
    case 'message.delta':
      upsertItem({ id: e.itemId, type: 'agentMessage' }, e.turnId, { kind: 'text', text: e.text });
      scheduleRender();
      break;
    case 'plan.delta':
      upsertItem({ id: e.itemId, type: 'plan' }, e.turnId, { kind: 'text', text: e.text });
      scheduleRender();
      break;
    case 'command.delta':
      upsertItem({ id: e.itemId, type: 'commandExecution' }, e.turnId, { kind: 'output', text: e.text });
      scheduleRender();
      break;
    case 'reasoning.summaryDelta':
      upsertItem({ id: e.itemId, type: 'reasoning' }, e.turnId, {
        kind: 'reasoningSummary',
        text: e.text,
        index: e.summaryIndex,
      });
      scheduleRender();
      break;
    case 'reasoning.delta':
      upsertItem({ id: e.itemId, type: 'reasoning' }, e.turnId, {
        kind: 'reasoningContent',
        text: e.text,
        index: e.contentIndex,
      });
      scheduleRender();
      break;
  }
  if (follow || e.type === 'approval.pending') bottom();
  else updateJumpBtn();
}

function reset() {
  closeVideoPreview();
  if (renderFrame !== null) {
    cancelAnimationFrame(renderFrame);
    renderFrame = null;
  }
  $('log').replaceChildren();
  turns.clear();
  turnOrder = [];
  cards.clear();
  expandedKeys.clear();
  queuedMessages = [];
  optimisticUsers = [];
  activeWorkingFocus = '';
  $('files-changed-card').hidden = true;
  $('files-changed-list').replaceChildren();
  turnId = null;
  currentThreadCwd = '';
  latestStatus = '';
  renderCards();
}

function hydrateSnapshot(s, id = threadId) {
  turns.clear();
  turnOrder = [];
  currentThreadCwd = s.thread?.cwd || '';
  setMessageFeedbackSnapshot(id || s.thread?.id, s.feedback);
  for (const t of s.turns || []) {
    const rec = ensureTurn(t.id, { status: t.status || 'completed' });
    if (t.error) rec.error = t.error;
    for (const i of t.items || []) upsertItem(i, t.id);
  }
}

async function pollDesktop(version) {
  if (revision !== version || document.hidden) return;
  try {
    const s = await api(route());
    if (revision !== version) return;
    const follow = !turnOrder.length || nearEnd();
    hydrateSnapshot(s);
    online = true;
    notice('');
    renderLogNow();
    if (follow) bottom();
  } catch (e) {
    if (revision !== version) return;
    online = false;
    notice(e.message);
  }
  controls();
  pollTimer = setTimeout(() => pollDesktop(version), 3000);
}

function closeStream() {
  if (source) {
    source.close();
    source = null;
  }
  online = false;
  eventQueue = null;
}

// Keep a single persistent device-level SSE connection alive across thread switches.
function ensureStream() {
  if (snapshotOnly || document.body.classList.contains('unpaired')) return;
  if (source && source.readyState !== EventSource.CLOSED) return;
  const stream = (source = new EventSource('/api/events'));
  stream.addEventListener('bridge', (event) => {
    if (source !== stream) return;
    const e = JSON.parse(event.data);
    debug('event', e.type, e.threadId, e.turnId);
    if (eventQueue) eventQueue.push(e);
    else update(e);
  });
  stream.addEventListener('ready', () => {
    if (source !== stream) return;
    const reconnected = wasDisconnected;
    wasDisconnected = false;
    online = true;
    notice('');
    controls();
    if (threadId && !loadingThread && (reconnected || snapshotLoadedFor !== threadId)) {
      void loadSnapshot(threadId, revision);
    }
  });
  stream.onerror = () => {
    if (source !== stream) return;
    online = false;
    wasDisconnected = true;
    controls();
    notice('连接中断，正在重连。若已更换配对设备，请重新配对。');
  };
}

async function loadSnapshot(id, version) {
  loadingThread = true;
  eventQueue = [];
  controls();
  try {
    const s = await api('/api/threads/' + encodeURIComponent(id));
    if (version !== revision) return;
    reset();
    hydrateSnapshot(s, id);
    snapshotLoadedFor = id;
    // Bidirectional sync: adopt the active thread's real desktop model, effort, and permission.
    if (s.settings) {
      applySyncedSettings(s.settings);
    } else {
      applySyncedSettings({
        model: s.thread?.model || modelCatalog.defaultModel,
        effort: s.thread?.reasoningEffort || modelCatalog.defaultEffort,
        permission: modelCatalog.defaultPermission || 'auto',
      });
    }
    const last = (s.turns || []).at(-1);
    turnId = last?.status === 'inProgress' ? last.id : null;
    latestStatus = s.thread.status.type === 'idle' ? last?.status || 'idle' : s.thread.status.type;
    cards = new Map((s.approvals || []).map((a) => [a.requestId, a]));
    loadingThread = false;
    notice('');
    renderCards();
    renderLogNow();
    const buffered = eventQueue || [];
    eventQueue = null;
    for (const e of buffered) update(e);
    bottom();
  } catch (e) {
    if (version !== revision) return;
    loadingThread = false;
    eventQueue = null;
    if (e.status === 401) {
      showPairGate(e.message);
      return;
    }
    notice(e.message);
    controls();
  }
}

async function select(id, { forceReload = false } = {}) {
  if (id && !draftMode && id === threadId && !forceReload && !loadingThread && online && !snapshotOnly) {
    return;
  }
  const version = ++revision;
  clearTimeout(pollTimer);
  if (id !== threadId || draftMode) {
    $('message').value = '';
    $('message').style.height = 'auto';
  }
  draftMode = false;
  threadId = id;
  reset();
  if (!id) {
    if (canCreateThread && !readOnly && !snapshotOnly) {
      startNewDraft();
      return;
    }
    loadingThread = false;
    controls();
    renderContextUsage();
    notice('此服务没有已共享的会话。');
    clearTimeout(listTimer);
    listTimer = setTimeout(() => {
      if (revision === version && !threadId && !draftMode && !document.hidden && !busy) void reload();
    }, 3000);
    return;
  }
  if (snapshotOnly) {
    closeStream();
    return pollDesktop(version);
  }
  ensureStream();
  await loadSnapshot(id, version);
  void loadContextUsage();
}

async function reload({ silent = false } = {}) {
  clearTimeout(listTimer);
  try {
    const { data } = await api('/api/threads');
    threadRecords = data;
    hidePairGate();
    const list = $('threads');
    list.replaceChildren(...data.map((t) => new Option(t.name || t.title || t.preview || t.id, t.id)));
    const selectedStillExists = Boolean(threadId && data.some((t) => t.id === threadId));
    if (selectedStillExists) list.value = threadId;
    else {
      list.value = '';
      threadId = null;
      draftMode = false;
      snapshotLoadedFor = null;
      reset();
      $('view-app').classList.remove('in-chat');
    }
    readOnly = !!data[0]?.readOnly;
    snapshotOnly = !!data[0]?.snapshotOnly;
    if (!snapshotOnly) {
      ensureStream();
      if (!modelsLoaded) void loadModels();
      if (!workspacesLoaded || !silent) await loadWorkspaces();
    }
    if (draftMode) {
      renderWorkspaceTrigger();
      renderSidebar();
      controls();
      return;
    }
    renderSidebar();
    if (selectedStillExists && (!silent || !online)) await select(threadId, { forceReload: !silent });
    else controls();
  } catch (e) {
    if (e.status === 401) {
      showPairGate(e.message);
      return;
    }
    notice(e.message);
    controls();
  }
}

/* ---- UI Event Bindings ---- */
$('btn-theme').onclick = toggleTheme;
$('btn-lightbox-close').onclick = closeLightbox;
$('lightbox').onclick = (e) => {
  if (e.target === $('lightbox')) closeLightbox();
};
$('btn-video-close').onclick = closeVideoPreview;
$('video-preview').onclick = (e) => {
  if (e.target === $('video-preview')) closeVideoPreview();
};
$('video-player').addEventListener('error', () => {
  const player = $('video-player');
  const status = $('video-status');
  if ($('video-preview').classList.contains('hidden') || !player.getAttribute('src')) return;
  status.textContent = '视频无法播放，可能是格式不受支持或文件已移动，可尝试下载原视频。';
  status.hidden = false;
});
$('video-player').addEventListener('loadedmetadata', () => {
  $('video-status').hidden = true;
});
$('btn-model-picker').onclick = async (e) => {
  e.stopPropagation();
  const pop = $('model-popover');
  const opening = pop.classList.contains('hidden');
  closePopovers();
  closeContextPopover();
  if (!opening) return;
  if (!modelsLoaded) await loadModels();
  modelMenuTarget = null;
  renderModelPopover();
  pop.classList.remove('hidden');
  $('btn-model-picker').setAttribute('aria-expanded', 'true');
};
$('btn-permission-picker').onclick = (e) => {
  e.stopPropagation();
  const pop = $('permission-popover');
  const opening = pop.classList.contains('hidden');
  closePopovers();
  closeContextPopover();
  if (!opening) return;
  renderPermPopover();
  pop.classList.remove('hidden');
  $('btn-permission-picker').setAttribute('aria-expanded', 'true');
};
$('model-popover').onclick = (e) => e.stopPropagation();
$('permission-popover').onclick = (e) => e.stopPropagation();
$('workspace-popover').onclick = (e) => e.stopPropagation();
$('btn-new-conv').onclick = () => startNewDraft();
$('btn-workspace-picker').onclick = async (e) => {
  e.stopPropagation();
  const pop = $('workspace-popover');
  const opening = pop.classList.contains('hidden');
  closePopovers();
  closeContextPopover();
  if (!opening) return;
  if (!workspacesLoaded) await loadWorkspaces();
  workspaceSearch = '';
  $('ws-picker-search').value = '';
  $('ws-custom-input').value = '';
  renderWorkspacePopover();
  pop.classList.remove('hidden');
  $('btn-workspace-picker').setAttribute('aria-expanded', 'true');
};
$('ws-picker-search').oninput = () => {
  workspaceSearch = $('ws-picker-search').value;
  renderWorkspacePopover();
};
const applyCustomWorkspace = () => {
  const raw = $('ws-custom-input').value.trim();
  if (!raw) return;
  if (!raw.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(raw)) {
    showToast('请输入工作目录的绝对路径');
    return;
  }
  selectedWorkspaceCwd = raw.replace(/[\\/]+$/, '') || raw;
  renderWorkspaceTrigger();
  closePopovers();
  controls();
};
$('ws-custom-apply').onclick = applyCustomWorkspace;
$('ws-custom-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    applyCustomWorkspace();
  }
});
const closeQuotaPopover = () => {
  const pop = $('quota-popover');
  const button = $('quota-button');
  if (!pop || !button) return;
  pop.hidden = true;
  button.setAttribute('aria-expanded', 'false');
};
const closeContextPopover = () => {
  const pop = $('context-usage-popover');
  const button = $('context-usage-button');
  if (!pop || !button) return;
  pop.hidden = true;
  button.setAttribute('aria-expanded', 'false');
};
$('context-usage-button').onclick = (e) => {
  e.stopPropagation();
  const pop = $('context-usage-popover');
  const button = $('context-usage-button');
  const opening = pop.hidden;
  if (opening) {
    closePopovers();
    closeQuotaPopover();
  }
  pop.hidden = !opening;
  button.setAttribute('aria-expanded', String(opening));
};
$('quota-button').onclick = (e) => {
  e.stopPropagation();
  const pop = $('quota-popover');
  const button = $('quota-button');
  const opening = pop.hidden;
  if (opening) closeContextPopover();
  pop.hidden = !opening;
  button.setAttribute('aria-expanded', String(opening));
};
document.addEventListener('click', (e) => {
  if (!$('quota-popover').hidden && !$('quota-popover').contains(e.target) && !$('quota-button').contains(e.target)) {
    closeQuotaPopover();
  }
  if (
    !$('context-usage-popover').hidden &&
    !$('context-usage-popover').contains(e.target) &&
    !$('context-usage-button').contains(e.target)
  ) {
    closeContextPopover();
  }
  if (
    !$('model-popover').classList.contains('hidden') &&
    !$('model-popover').contains(e.target) &&
    !$('btn-model-picker').contains(e.target)
  ) {
    closePopovers();
  }
  if (
    !$('permission-popover').classList.contains('hidden') &&
    !$('permission-popover').contains(e.target) &&
    !$('btn-permission-picker').contains(e.target)
  ) {
    closePopovers();
  }
  if (
    !$('workspace-popover').classList.contains('hidden') &&
    !$('workspace-popover').contains(e.target) &&
    !$('btn-workspace-picker').contains(e.target)
  ) {
    closePopovers();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeQuotaPopover();
    closeContextPopover();
    closePopovers();
    closeLightbox();
    closeVideoPreview();
  }
});
$('image-input').onchange = async () => {
  const files = $('image-input').files;
  if (files?.length) await addImageFiles(files);
  $('image-input').value = '';
};
$('message').addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  const imgFiles = [];
  for (const it of items) {
    if (it.kind === 'file' && it.type.startsWith('image/')) {
      const f = it.getAsFile();
      if (f) imgFiles.push(f);
    }
  }
  if (imgFiles.length) {
    e.preventDefault();
    void addImageFiles(imgFiles);
  }
});
$('btn-back').onclick = () => {
  $('view-app').classList.remove('in-chat');
  renderSidebar();
};
$('btn-jump-approval').onclick = () => {
  const first = $('approvals').firstElementChild;
  if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
};
$('conv-search').oninput = () => {
  sidebarSearch = $('conv-search').value;
  renderSidebar();
};
for (const chip of document.querySelectorAll('.filter-bar .chip')) {
  chip.onclick = () => {
    sidebarFilter = chip.dataset.filter;
    for (const c of document.querySelectorAll('.filter-bar .chip')) c.classList.toggle('active', c === chip);
    renderSidebar();
  };
}

$('threads').onchange = () => {
  $('view-app').classList.add('in-chat');
  select($('threads').value).catch((e) => notice(e.message));
};
$('thread-refresh').onclick = () => reload({ silent: true });
$('refresh').onclick = () => reload({ silent: false });

for (const button of $('send-mode').querySelectorAll('button')) {
  button.onclick = () => {
    sendMode = button.dataset.mode;
    controls();
  };
}

$('pair-code').oninput = () => {
  const input = $('pair-code');
  const cleaned = input.value.replace(/\D/g, '').slice(0, 6);
  if (cleaned !== input.value) input.value = cleaned;
};

$('pair-form').onsubmit = async (e) => {
  e.preventDefault();
  const input = $('pair-code');
  const code = input.value.replace(/\D/g, '').slice(0, 6);
  input.value = code;
  if (!/^\d{6}$/.test(code)) {
    notice('请输入六位数字配对码。');
    return;
  }
  const submit = $('pair-submit');
  submit.disabled = true;
  try {
    await pairRequest({ code });
    input.value = '';
    online = false;
    await reload();
    startQuotaSync();
    startContextUsageSync();
  } catch (err) {
    notice(pairMessages[err.code] || '配对失败，请检查连接后重试。');
  } finally {
    submit.disabled = false;
  }
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !busy) void reload({ silent: true });
});

$('message').oninput = () => {
  const m = $('message');
  m.style.height = 'auto';
  m.style.height = Math.min(m.scrollHeight, 140) + 'px';
  controls();
};
$('message').addEventListener('keydown', (e) => {
  if (
    e.key === 'Enter' &&
    !e.shiftKey &&
    !e.isComposing &&
    window.matchMedia('(pointer: fine)').matches
  ) {
    e.preventDefault();
    if (!$('send').disabled) $('compose').requestSubmit();
  }
});

$('compose').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('message').value.trim(),
    images = pendingImages.map(({ dataUrl, name }) => ({ dataUrl, name })),
    optimisticAtts = pendingImages.map(({ dataUrl, name }) => ({ type: 'image', url: dataUrl, label: name })),
    version = revision;
  if (readOnly || !online || busy || (!threadId && !draftMode) || (!text && !images.length)) return;
  closePopovers();
  busy = true;
  controls();
  try {
    if (draftMode) {
      const cwd = selectedWorkspaceCwd ? selectedWorkspaceCwd : null;
      const created = await api('/api/threads', {
        cwd,
        ...(cwd === null && text ? { prompt: text.slice(0, 120) } : {}),
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(selectedEffort ? { effort: selectedEffort } : {}),
        ...(selectedPermission ? { permission: selectedPermission } : {}),
      });
      const newThread = created?.thread;
      if (!newThread?.id) throw new Error('创建新会话失败，请稍后重试。');
      const record = {
        ...newThread,
        preview: newThread.preview || text.slice(0, 120) || '新会话',
      };
      draftMode = false;
      threadId = record.id;
      snapshotLoadedFor = record.id;
      eventQueue = null;
      reset();
      threadRecords = [record, ...threadRecords.filter((t) => t.id !== record.id)];
      const list = $('threads');
      list.replaceChildren(...threadRecords.map((t) => new Option(t.name || t.title || t.preview || t.id, t.id)));
      list.value = record.id;
      if (created.settings) applySyncedSettings(created.settings);
      $('view-app').classList.add('in-chat');
      const payload = {
        text,
        ...(images.length ? { images } : {}),
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(selectedEffort ? { effort: selectedEffort } : {}),
        ...(selectedPermission ? { permission: selectedPermission } : {}),
      };
      optimisticUsers.push({ text, attachments: optimisticAtts });
      renderLogNow();
      try {
        await api(route() + '/messages', payload);
      } catch (sendErr) {
        optimisticUsers = optimisticUsers.filter((u) => u.text !== text);
        renderLogNow();
        throw sendErr;
      }
    } else if (snapshotOnly) {
      if (!text) return;
      queueNotice = '';
      if (!confirm('将消息加入桌面会话的队列？原任务可能稍后才会接收，执行时会使用你的模型额度。'))
        return;
      try {
        await api(route() + '/queue', { text });
        queueNotice = '已入队 · 以会话中的新消息为准';
      } catch (e) {
        queueNotice = '未确认入队，请先在 Mac 核实，避免重复发送';
        throw e;
      }
    } else if (!turnId) {
      const payload = {
        text,
        ...(images.length ? { images } : {}),
        ...(selectedModel ? { model: selectedModel } : {}),
        ...(selectedEffort ? { effort: selectedEffort } : {}),
        ...(selectedPermission ? { permission: selectedPermission } : {}),
      };
      await api(route() + '/messages', payload);
      optimisticUsers.push({ text, attachments: optimisticAtts });
      renderLogNow();
    } else if (sendMode === 'steer') {
      await api(route() + '/steer', { text, expectedTurnId: turnId, ...(images.length ? { images } : {}) });
      addTurnNote(turnId, 'steer', '已引导当前任务', text || `[${images.length} 张图片]`);
      renderLogNow();
    } else {
      await api(route() + '/queue', { text, ...(images.length ? { images } : {}) });
      queuedMessages.push(text || `[${images.length} 张图片]`);
      addTurnNote(turnId, 'queue', '已加入排队', text || `[${images.length} 张图片]`);
      renderLogNow();
    }
    if (version === revision) {
      if ($('message').value.trim() === text) {
        $('message').value = '';
        $('message').oninput();
      }
      if (images.length) {
        pendingImages = [];
        renderPendingImages();
      }
    }
    bottom();
  } catch (e) {
    notice(e.message);
  } finally {
    busy = false;
    controls();
  }
};

$('stop').onclick = async () => {
  if (!turnId || !online) return;
  $('stop').disabled = true;
  try {
    await api(route() + '/interrupt', { turnId });
    addTurnNote(turnId, 'turn', '已请求停止', '等待任务中断');
    renderLogNow();
  } catch (e) {
    notice(e.message);
  } finally {
    $('stop').disabled = false;
  }
};

try {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (ticket) {
    history.replaceState(null, '', location.pathname);
    try {
      await pairRequest({ ticket });
    } catch (err) {
      let alreadyPaired = false;
      try {
        await api('/api/health');
        alreadyPaired = true;
      } catch {}
      if (!alreadyPaired) {
        showPairGate(
          err.code === 'PAIR_EXPIRED' || err.code === 'INVALID_TICKET'
            ? '配对链接已失效。请输入桌面端显示的六位配对码继续配对。'
            : pairMessages[err.code] || '配对链接无法使用。请输入桌面端显示的六位配对码继续配对。',
        );
      }
    }
  }
  if (!document.body.classList.contains('unpaired')) {
    renderQuota();
    await reload();
    startQuotaSync();
    startContextUsageSync();
  }
} catch (e) {
  notice(e.message);
  controls();
}
