const $ = (id) => document.getElementById(id);
const labels = {
  active: '运行中',
  idle: '空闲',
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
  el.className = cls;
  el.textContent = text;
  return el;
};
const notice = (msg) => {
  $('notice').hidden = !msg;
  $('notice').textContent = msg;
};
let snapshotOnly = false,
  readOnly = false,
  pollTimer,
  queueNotice = '';
let source,
  threadId,
  turnId,
  online = false,
  busy = false,
  revision = 0,
  notify = false;
let cards = new Map(),
  items = new Map(),
  latestStatus;
const route = () => '/api/threads/' + encodeURIComponent(threadId);
async function api(path, data) {
  const r = await fetch(
    path,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  );
  if (!r.ok) {
    if (r.status === 401) throw Error('请在 Mac 上生成新的配对链接，再用本浏览器打开。');
    if (r.status === 409) throw Error('任务或审批状态已变化，请刷新会话。');
    throw Error('无法完成操作（' + r.status + '），请检查连接。');
  }
  return r.json();
}
function controls() {
  $('compose').hidden = readOnly;
  $('bell').hidden = snapshotOnly;
  $('status').textContent = online ? '在线' : '未连接';
  $('status').classList.toggle('live', online);
  $('message').disabled = !online;
  $('send').disabled = !online || busy || !$('message').value.trim();
  $('stop').hidden = !online || !turnId;
  $('hint').textContent = !online
    ? '等待连接'
    : turnId
      ? '发送消息将引导当前任务'
      : '输入消息，开始新一轮';
  $('state').textContent = cards.size ? '等待审批 · ' + cards.size : label(latestStatus);
  if (snapshotOnly) {
    $('hint').textContent = readOnly
      ? '只读快照 · 消息和审批请在 Mac 上操作'
      : queueNotice || '追问将排队，审批请在 Mac 上操作';
    $('message').placeholder = '排队追问…';
    $('state').textContent = '桌面进度 · 约 3 秒刷新';
    $('stop').hidden = true;
    if (readOnly) $('send').disabled = $('message').disabled = true;
  }
  for (const btn of $('approvals').querySelectorAll('button')) btn.disabled = !online;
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
    notice('当前浏览器仅支持页面内提示。');
    return;
  }
  if (!notify && (await Notification.requestPermission()) !== 'granted') {
    notice('浏览器未允许系统通知。');
    return;
  }
  notify = !notify;
  $('bell').classList.toggle('on', notify);
  $('bell').title = notify ? '关闭通知' : '开启通知';
  $('bell').setAttribute('aria-label', $('bell').title);
  notice(notify ? '通知已开启，页面需保持连接。' : '已关闭系统通知。');
};
const nearEnd = () => document.documentElement.scrollHeight - scrollY - innerHeight < 160;
function bottom() {
  window.scrollTo(0, document.documentElement.scrollHeight);
}
function fileView(change) {
  const action = { add: '新增', update: '修改', delete: '删除' }[change.kind] || '变更';
  const target = change.movePath ? ' → ' + change.movePath : '';
  return create('pre', action + ' ' + change.path + target + '\n' + (change.diff || '暂无差异'));
}
function item(i, turn, delta) {
  const key = turn + '/' + i.id;
  let record = items.get(key);
  if (!record) {
    const el = create('div', '', i.type);
    record = { el, data: {} };
    items.set(key, record);
    $('log').append(el);
  }
  const { el, data } = record;
  const open = el.firstElementChild?.open ?? false;
  if (delta !== undefined) {
    const field = i.type === 'agentMessage' ? 'text' : 'output';
    data[field] = (data[field] || '') + delta;
  }
  Object.assign(data, i);
  if (i.type === 'agentMessage' || i.type === 'plan') {
    el.replaceChildren(
      create('div', i.type === 'plan' ? '计划' : 'Codex', 'who'),
      create('p', data.text),
    );
  } else if (i.type === 'userMessage') el.textContent = data.text;
  else {
    const box = create('details');
    box.open = open;
    box.append(
      create('summary', [label(i.type), data.tool, label(data.status)].filter(Boolean).join(' · ')),
    );
    if (data.command) box.append(create('pre', data.command));
    if (data.output) box.append(create('pre', data.output));
    for (const change of data.changes || []) box.append(fileView(change));
    el.replaceChildren(box);
  }
}
function renderCards() {
  $('approvals').replaceChildren();
  for (const card of cards.values()) {
    const box = create('article', '', 'approval');
    const title = card.command ? '命令审批' : card.changes ? '文件审批' : '需要电脑处理';
    box.append(create('span', card.sent ? '已提交，等待确认' : title, 'badge'));
    if (card.reason) box.append(create('p', card.reason));
    if (card.command) box.append(create('pre', card.command));
    if (card.cwd) box.append(create('div', card.cwd, 'path'));
    for (const change of card.changes || []) box.append(fileView(change));
    if (!card.sent) {
      const actions = create('div', '', 'actions');
      if (!card.decisions.length) actions.append(create('p', '请在原始客户端查看并处理此请求。'));
      for (const d of card.decisions) {
        const btn = create('button', label(d), d);
        btn.onclick = async () => {
          if (!online || card.sent) return;
          if (d === 'accept' && !confirm('确认允许本次操作？')) return;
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
      box.append(actions);
    }
    $('approvals').append(box);
  }
  controls();
}
function update(e) {
  if (e.type === 'connection.disconnected' || e.type === 'thread.closed') {
    online = false;
    controls();
    source.close();
    notice('上游连接已关闭，请重新连接。');
    return;
  }
  if (e.threadId !== threadId) return;
  const follow = nearEnd();
  switch (e.type) {
    case 'approval.pending':
      cards.set(e.requestId, e);
      signal('Codex 有待处理请求');
      renderCards();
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
      break;
    case 'turn.started':
      turnId = e.turnId;
      latestStatus = 'active';
      break;
    case 'turn.completed':
      turnId = null;
      latestStatus = e.status;
      signal('Codex 任务' + label(e.status));
      break;
    case 'item.started':
    case 'item.completed':
      item(e.item, e.turnId);
      break;
    case 'message.delta':
    case 'command.delta':
      item(
        { id: e.itemId, type: e.type === 'message.delta' ? 'agentMessage' : 'commandExecution' },
        e.turnId,
        e.text,
      );
      break;
  }
  controls();
  $('stamp').textContent = '刚刚更新';
  if (follow || e.type === 'approval.pending') bottom();
}
function reset() {
  $('log').replaceChildren();
  items.clear();
  cards.clear();
  turnId = null;
  latestStatus = '';
  renderCards();
}
async function pollDesktop(version) {
  if (revision !== version || document.hidden) return;
  try {
    const s = await api(route());
    if (revision !== version) return;
    const follow = !items.size || nearEnd();
    const seen = new Set();
    for (const t of s.turns)
      for (const i of t.items) {
        seen.add(t.id + '/' + i.id);
        item(i, t.id);
      }
    for (const [key, record] of items)
      if (!seen.has(key)) {
        record.el.remove();
        items.delete(key);
      }
    online = true;
    notice('');
    $('stamp').textContent = new Date(s.sampledAt).toLocaleTimeString();
    if (follow) bottom();
  } catch (e) {
    if (revision !== version) return;
    online = false;
    notice(e.message);
  }
  controls();
  pollTimer = setTimeout(() => pollDesktop(version), 3000);
}
async function select(id) {
  const version = ++revision;
  clearTimeout(pollTimer);
  $('stamp').textContent = '';
  source?.close();
  online = false;
  if (id !== threadId) $('message').value = '';
  threadId = id;
  reset();
  if (!id) {
    notice('此服务没有已共享的会话。');
    return;
  }
  if (snapshotOnly) return pollDesktop(version);
  await api(route() + '/attach', {});
  if (version !== revision) return;
  const stream = (source = new EventSource('/api/events?threadId=' + encodeURIComponent(id)));
  let queue = [],
    round = 0;
  stream.addEventListener('bridge', (event) => {
    if (version !== revision) return;
    const e = JSON.parse(event.data);
    if (queue) queue.push(e);
    else update(e);
  });
  stream.addEventListener('ready', async () => {
    const frame = ++round;
    queue = [];
    try {
      const s = await api(route());
      if (version !== revision || frame !== round) return;
      reset();
      for (const t of s.turns) for (const i of t.items) item(i, t.id);
      const last = s.turns.at(-1);
      turnId = last?.status === 'inProgress' ? last.id : null;
      latestStatus = s.thread.status.type === 'idle' ? last?.status || 'idle' : s.thread.status.type;
      cards = new Map(s.approvals.map((a) => [a.requestId, a]));
      online = true;
      notice('');
      renderCards();
      for (const e of queue) update(e);
      queue = null;
      bottom();
    } catch (e) {
      if (version === revision) {
        stream.close();
        notice(e.message);
        online = false;
        controls();
      }
    }
  });
  stream.onerror = () => {
    if (version !== revision) return;
    round++;
    online = false;
    controls();
    notice('连接中断，正在重连。若已更换配对设备，请重新配对。');
  };
}
async function reload() {
  try {
    const { data } = await api('/api/threads');
    const list = $('threads');
    list.replaceChildren(...data.map((t) => new Option(t.name || t.preview || t.id, t.id)));
    if (data.some((t) => t.id === threadId)) list.value = threadId;
    readOnly = !!data[0]?.readOnly;
    snapshotOnly = !!data[0]?.snapshotOnly;
    await select(list.value);
  } catch (e) {
    notice(e.message);
    online = false;
    controls();
  }
}
$('threads').onchange = () => select($('threads').value).catch((e) => notice(e.message));
$('refresh').onclick = reload;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && threadId && !busy) void reload();
});
$('message').oninput = () => {
  const m = $('message');
  m.style.height = 'auto';
  m.style.height = m.scrollHeight + 'px';
  controls();
};
$('compose').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('message').value.trim(),
    version = revision;
  if (readOnly || !online || busy || !text) return;
  busy = true;
  controls();
  try {
    if (snapshotOnly) {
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
    } else if (turnId) await api(route() + '/steer', { text, expectedTurnId: turnId });
    else await api(route() + '/messages', { text });
    if (version === revision && $('message').value.trim() === text) {
      $('message').value = '';
      $('message').oninput();
    }
  } catch (e) {
    notice(e.message);
  } finally {
    busy = false;
    controls();
  }
};
$('stop').onclick = async () => {
  if (turnId && online && confirm('要停止当前任务吗？'))
    try {
      await api(route() + '/interrupt', { turnId });
    } catch (e) {
      notice(e.message);
    }
};
try {
  const ticket = new URLSearchParams(location.hash.slice(1)).get('pair');
  if (ticket) {
    history.replaceState(null, '', location.pathname);
    // Some gateways ask the Mac user to confirm this phone with a short code.
    for (let polls = 0; ; polls++) {
      const result = await api('/api/pair', { ticket });
      if (!result.pending) break;
      if (polls >= 70) throw Error('等待 Mac 确认超时，请重新扫码。');
      notice('配对码 ' + result.code + ' · 请在 Mac 上输入此码确认');
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  await reload();
} catch (e) {
  notice(e.message);
  controls();
}
