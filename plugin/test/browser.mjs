// Renders the desktop panel in headless Chrome against the real MCP server and
// a fake App Server. A small host page plays the Codex side of the MCP Apps
// bridge, so the panel sees exactly the postMessage protocol a host speaks.
// Run: node test/browser.mjs [screenshot-directory]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const { chromium } = createRequire(import.meta.url)('../../bridge/node_modules/playwright-core/index.mjs');
const root = new URL('../plugins/codex-lan-companion/', import.meta.url).pathname;
const fakeApp = new URL('./fixtures/fake-app-server.mjs', import.meta.url).pathname;
const shots = process.argv[2];

const dir = mkdtempSync(join(tmpdir(), 'lan-browser-'));
const codex = join(dir, 'fake-codex');
writeFileSync(codex, `#!/bin/sh\nexec "${process.execPath}" "${fakeApp}" "$@"\n`);
chmodSync(codex, 0o755);
const config = join(dir, 'companion.json');
writeFileSync(config, JSON.stringify({ codex, cwd: dir }));
const runtime = join(dir, 'bridge-runtime');
const scratchDir = join(dir, 'scratch-codex');
const server = spawn(process.execPath, [root + 'server.mjs'], {
  env: {
    ...process.env,
    CODEX_LAN_CONFIG: config,
    CODEX_LAN_HOST: '127.0.0.1',
    CODEX_LAN_PORT: '0',
    CODEX_LAN_SCRATCH_DIR: scratchDir,
    CODEX_LAN_BRIDGE_RUNTIME: runtime,
    CODEX_LAN_DESKTOP_BRIDGE_DIR: join(runtime, 'no-desktop-bridge'),
    CODEX_LAN_BRIDGE_TRANSPORT: 'ipc',
    CODEX_LAN_BRIDGE_HEARTBEAT_TIMEOUT_MS: '1500',
    ...(process.env.LAN_DEBUG
      ? { CODEX_LAN_DEBUG: '1', CODEX_LAN_DEBUG_LOG: join(runtime, 'gateway.log') }
      : {}),
    FAKE_APP_LOG: join(runtime, 'fake-app.log'),
  },
  stdio: ['pipe', 'pipe', 'inherit'],
});
let buffer = '';
let next = 0;
const waiting = new Map();
server.stdout.setEncoding('utf8');
server.stdout.on('data', (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    const message = JSON.parse(line);
    const job = waiting.get(message.id);
    if (job) waiting.delete(message.id), job(message);
  }
});
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = ++next;
    waiting.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
const calls = [];
const call = async (name, args) => {
  calls.push({ name, args });
  const response = await rpc('tools/call', { name, arguments: args });
  return response.result;
};
await rpc('initialize', { protocolVersion: '2026-01-26', capabilities: {} });
server.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
const render = async (view) =>
  (await rpc('resources/read', { uri: 'ui://codex-lan-companion/' + view })).result.contents[0].text;

// The host page: an opaque-origin iframe plus the host end of the bridge.
const pages = new Map();
pages.set('/panel.html', await render('panel'));
pages.set('/thread.html', await render('thread'));
pages.set(
  '/host.html',
  `<!doctype html><meta charset="utf-8"><style>body{margin:0;display:flex}iframe{width:440px;height:1100px;border:1px solid #ccc}</style>
  <iframe id="frame" sandbox="allow-scripts"></iframe>
  <script>
    const frame = document.getElementById('frame');
    let next = 0; const waiting = new Map();
    window.addEventListener('message', async (event) => {
      if (event.source !== frame.contentWindow) return;
      const m = event.data;
      if (!m || m.jsonrpc !== '2.0') return;
      if (m.method === 'ui/notifications/initialized') return;
      if (m.method === 'ui/initialize')
        return reply(m.id, { protocolVersion: m.params.protocolVersion, hostCapabilities: {}, hostContext: {} });
      if (m.method === 'tools/call') {
        const id = m.id;
        return window.hostCall(m.params).then((result) => reply(id, result), (error) => reply(m.id, null, error));
      }
    });
    function reply(id, result, error) {
      frame.contentWindow.postMessage({ jsonrpc: '2.0', id, ...(error ? { error } : { result }) }, '*');
    }
  </script>`,
);
const site = createServer((req, res) => {
  if (req.url === '/favicon.ico') return res.writeHead(204).end();
  const type = req.url?.startsWith('/host') ? 'text/html' : req.url?.startsWith('/panel') || req.url?.startsWith('/thread') ? 'text/html;profile=mcp-app' : '';
  res.writeHead(pages.has(req.url?.split('?')[0]) ? 200 : 404, { 'Content-Type': type });
  res.end(pages.get(req.url?.split('?')[0]) ?? '');
});
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + site.address().port;

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 760, height: 1150 }, locale: 'zh-CN' });
  page.setDefaultTimeout(10000);
  await page.exposeFunction('hostCall', async (params) => {
    const response = await rpc('tools/call', params);
    if (response.error) throw response.error;
    return response.result;
  });
  const errors = [];
  const external = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (process.env.LAN_DEBUG) console.log('[chrome]', message.type(), message.text());
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('request', (request) => {
    if (process.env.LAN_DEBUG && (request.url().includes('/api/') || request.url().includes('events'))) console.log('REQ', request.method(), request.url(), request.postData() || '');
    if (!request.url().startsWith(origin)) external.push(request.url());
  });
  page.on('response', (response) => {
    if (process.env.LAN_DEBUG && (response.url().includes('/api/') || response.url().includes('events'))) console.log('RESP', response.status(), response.url());
  });
  const frame = (view) => page.frameLocator('#frame[src^="/' + view + '"]');
  const open = async (view) => {
    await page.goto(origin + '/host.html');
    await page.evaluate((path) => (document.getElementById('frame').src = path), '/' + view + '.html');
  };
  const shot = async (name) => {
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.locator('#frame').screenshot({ path: join(shots, name + '.png') });
    }
  };

  // Opening the panel automatically enables phone access and generates a QR + 6-digit code
  // without any manual toggle or generate button.
  await open('panel');
  await frame('panel').locator('#state:has-text("仅本机在线")').waitFor({ timeout: 10000 });
  assert.equal(await frame('panel').locator('#toggle').count(), 0, 'no manual toggle switch on simplified panel');
  await frame('panel').locator('#qr-svg rect').first().waitFor({ timeout: 8000 });
  const status = (await call('lan_status', {})).structuredContent;
  let phone = status.origin;
  const link = await frame('panel').locator('#link').innerText();
  const code = await frame('panel').locator('#pair-code').innerText();
  if (process.env.LAN_DEBUG) console.log({ link: link.slice(0, 60), phone });
  assert(link.startsWith(phone + '/#pair='));
  assert.match(code, /^\d{6}$/);
  assert.match(await frame('panel').locator('#countdown').innerText(), /秒/);
  assert.match(await frame('panel').locator('#code-countdown').innerText(), /剩余 \d+:\d\d/);
  assert.match(await frame('panel').locator('#lan-hint').innerText(), /只监听本机/);
  await shot('panel-pairing');

  // Scanning the link pairs the phone directly, with no desktop confirmation.
  const secret = link.split('#pair=')[1];
  const redeem = (payload) =>
    fetch(phone + '/api/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: phone, 'User-Agent': 'iPhone Safari/605' },
      body: JSON.stringify(payload),
    });
  const direct = await redeem({ ticket: secret });
  assert.equal(direct.status, 200);
  assert.equal((await direct.json()).ok, true);
  assert.match(direct.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  await frame('panel').locator('#devices li').first().waitFor({ timeout: 8000 });
  assert.match(await frame('panel').locator('#devices li').innerText(), /iPhone · Safari[\s\S]*全部手机任务/);
  await shot('panel-device');
  await frame('panel').locator('#devices button:has-text("撤销")').click();
  await frame('panel').locator('#devices-section').waitFor({ state: 'hidden' });

  // Refreshing QR generates a fresh code and link.
  await frame('panel').locator('#pair').click();
  let link2 = link;
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && link2 === link) {
    await delay(100);
    link2 = await frame('panel').locator('#link').innerText();
  }
  assert.notEqual(link2, link);
  const code2 = await frame('panel').locator('#pair-code').innerText();
  assert.match(code2, /^\d{6}$/);
  const secret2 = link2.split('#pair=')[1];
  const byCode = await fetch(phone + '/api/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: phone, 'User-Agent': 'Android Chrome/120' },
    body: JSON.stringify({ code: code2 }),
  });
  assert.equal(byCode.status, 200);
  await frame('panel').locator('#devices li').first().waitFor({ timeout: 8000 });
  assert.match(await frame('panel').locator('#devices li').innerText(), /Android · Chrome[\s\S]*全部手机任务/);
  await frame('panel').locator('#devices button:has-text("撤销")').click();
  await frame('panel').locator('#devices-section').waitFor({ state: 'hidden' });

  // The thread panel: gateway is already running automatically; create a task and offer it to a phone.
  await open('thread');
  await frame('thread').locator('#tasks').waitFor();
  await frame('thread').locator('#state:has-text("仅本机在线")').waitFor({ timeout: 8000 });
  phone = (await call('lan_status', {})).structuredContent.origin;
  await frame('thread').locator('#title').fill('整理项目文档');
  await frame('thread').locator('#create').click();
  const task = frame('thread').locator('#task-list li').first();
  await task.waitFor();
  assert.match(await task.innerText(), /整理项目文档[\s\S]*空闲/);
  await task.locator('button:has-text("在手机上继续")').click();
  await task.locator('xpath=ancestor::body').locator('#qr-svg rect').first().waitFor();
  const scopedLink = await frame('thread').locator('#link').innerText();
  const scopedCode = await frame('thread').locator('#pair-code').innerText();
  assert.match(scopedCode, /^\d{6}$/);
  const scoped = (await call('lan_status', {})).structuredContent;
  assert.equal(scoped.threads.length, 1);
  await shot('thread');

  // Phone page: an unpaired device sees the code form; a wrong code is
  // reported, and the desktop code completes pairing after the link is gone.
  const phonePage = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const phoneRequests = [];
  phonePage.on('pageerror', (error) => errors.push('phone: ' + error.message));
  phonePage.on('dialog', (dialog) => dialog.accept());
  phonePage.on('console', (message) => {
    if (process.env.LAN_DEBUG) console.log('[phone]', message.type(), message.text());
  });
  phonePage.on('request', (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith('/api/')) {
      phoneRequests.push({ method: request.method(), pathname, body: request.postData() || '' });
      if (process.env.LAN_DEBUG) console.log('PHONE_REQ', request.method(), pathname, request.postData() || '');
    }
  });
  phonePage.on('response', (response) => {
    const pathname = new URL(response.url()).pathname;
    if (process.env.LAN_DEBUG && pathname.startsWith('/api/'))
      console.log('PHONE_RESP', response.status(), pathname);
  });
  const phoneShot = async (name) => {
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await phonePage.screenshot({ path: join(shots, name + '.png') });
    }
  };
  await phonePage.goto(phone + '/');
  if (process.env.LAN_DEBUG) await phonePage.evaluate(() => localStorage.setItem('codex-debug', '1'));
  await phonePage.locator('#pair-gate').waitFor();
  assert.match(await phonePage.locator('#notice').innerText(), /尚未配对或配对已失效/);
  await phonePage.locator('#pair-code').fill('000000');
  await phonePage.locator('#pair-submit').click();
  await phonePage.locator('#notice:has-text("配对码不正确")').waitFor();
  await phonePage.locator('#pair-code').fill(scopedCode);
  await phonePage.locator('#pair-submit').click();
  await phonePage.locator('#pair-gate').waitFor({ state: 'hidden' });
  await phonePage.locator('#status:has-text("在线")').waitFor({ timeout: 8000 });
  assert.equal(await phonePage.evaluate(() => document.body.classList.contains('unpaired')), false);
  assert.equal(await phonePage.locator('#compose').isVisible(), true);
  assert.equal(await phonePage.locator('#send-mode').isHidden(), true);

  // Verify the mobile two-view shell: theme & notification controls live in the sidebar header
  // (removed from chat header to give the thread title more room), and returning to the chat
  // keeps the single persistent SSE connection.
  assert.equal(await phonePage.locator('#chat-pane #btn-theme-chat').count(), 0);
  assert.equal(await phonePage.locator('#chat-pane #bell').count(), 0);
  assert.equal(await phonePage.locator('#sidebar #btn-theme').count(), 1);
  assert.equal(await phonePage.locator('#sidebar #bell').count(), 1);
  // New sessions start from the home sidebar, not the conversation header.
  assert.equal(await phonePage.locator('#btn-new-conv-chat').count(), 0);
  await phonePage.locator('#btn-back').click();
  await phonePage.locator('#sidebar').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await phonePage.locator('#btn-new-conv').isHidden(), true);
  assert.match(await phonePage.locator('#conv-list .conv-item').first().innerText(), /整理项目文档/);
  await phoneShot('phone-sidebar');
  await phonePage.locator('#conv-list .conv-item').first().click();
  await phonePage.locator('#chat-pane').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await phonePage.locator('#status').innerText(), '在线');
  assert.equal(
    phoneRequests.filter((r) => r.pathname === '/api/events').length,
    1,
    'returning to conversation must keep the single persistent SSE connection',
  );

  const readFakeRecv = () =>
    readFileSync(join(runtime, 'fake-app.log'), 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('recv '))
      .map((line) => JSON.parse(line.slice(5)));

  // 1. Idle thread: first message must go to /messages and start a turn.
  await phonePage.locator('#message').fill('请执行并审批');
  await phonePage.locator('#send:not([disabled])').waitFor({ timeout: 8000 });
  await phonePage.locator('#send').click();
  await phonePage.locator('#log .turn-block .userMessage').first().waitFor({ timeout: 8000 });
  assert.match(await phonePage.locator('#log .turn-block .userMessage').first().innerText(), /请执行并审批/);
  assert.equal(
    phoneRequests.some((r) => r.method === 'POST' && r.pathname.endsWith('/messages')),
    true,
    'first idle message must POST to /messages',
  );
  assert.equal(
    phoneRequests.some((r) => r.method === 'POST' && r.pathname.endsWith('/queue')),
    false,
    'first idle message must not POST to /queue',
  );

  // 2. Approval card appears with command, cwd, and risk details; stop & send-mode visible.
  await phonePage.locator('.approval-title').waitFor({ timeout: 8000 });
  const approvalText = await phonePage.locator('article.approval').innerText();
  assert.match(approvalText, /允许 Codex 执行这条命令/);
  assert.match(approvalText, /桌面工作目录/);
  assert.match(approvalText, /\/usr\/bin\/true/);
  assert.match(approvalText, /fake approval/);
  assert(approvalText.includes(dir), 'approval card should display cwd');
  await phonePage.locator('#stop').waitFor({ state: 'visible', timeout: 8000 });
  await phonePage.locator('#send-mode').waitFor({ state: 'visible', timeout: 8000 });
  await phonePage.locator('#btn-jump-approval').waitFor({ state: 'visible', timeout: 8000 });

  // 3. While turn is active and approval is pending, steer the active turn.
  await phonePage.locator('#send-mode button[data-mode="steer"]').click();
  await phonePage.locator('#message').fill('请优先检查日志');
  await phonePage.locator('#send:not([disabled])').waitFor({ timeout: 8000 });
  await phonePage.locator('#send').click();
  await phonePage.waitForFunction(() => document.querySelector('#message').value === '', { timeout: 8000 });
  assert.equal(
    phoneRequests.some((r) => r.method === 'POST' && r.pathname.endsWith('/steer')),
    true,
    'steer mode must POST to /steer',
  );
  assert.equal(await phonePage.locator('.approval-title').isVisible(), true);

  // 4. Keep turn active, switch to queue mode, and enqueue a follow-up message.
  await phonePage.locator('#send-mode button[data-mode="queue"]').click();
  await phonePage.locator('#message').fill('完成后整理摘要');
  await phonePage.locator('#send:not([disabled])').waitFor({ timeout: 8000 });
  await phonePage.locator('#send').click();
  await phonePage.waitForFunction(() => document.querySelector('#message').value === '', { timeout: 8000 });
  assert.equal(
    phoneRequests.some((r) => r.method === 'POST' && r.pathname.endsWith('/queue')),
    true,
    'queue mode must POST to /queue',
  );
  await phonePage.locator('#queue-pills .queue-pill').waitFor({ state: 'visible', timeout: 8000 });
  assert.match(await phonePage.locator('#queue-pills').innerText(), /完成后整理摘要/);
  assert.equal(await phonePage.locator('.approval-title').isVisible(), true);
  await phoneShot('phone-approval');

  // 5. Approve once: approval clears, turn work group collapses the command step,
  // expanding the work group and command reveals terminal output, and queued turn finishes.
  await phonePage.locator('article.approval .accept').click();
  await phonePage.locator('article.approval').waitFor({ state: 'detached', timeout: 8000 });
  await phonePage.waitForFunction(
    () =>
      document.querySelector('#queue-pills').hidden &&
      document.querySelector('#stop').hidden &&
      document.querySelectorAll('#log .agentMessage').length >= 2,
    { timeout: 8000 },
  );
  const firstGroup = phonePage.locator('#log .turn-block').first().locator('.step-group');
  await firstGroup.waitFor({ timeout: 8000 });
  await firstGroup.locator('> summary').click();
  assert.equal(await firstGroup.locator('.step-note-steer').count(), 1);
  assert.equal(await firstGroup.locator('.step-note-queue').count(), 1);
  const cmdDetails = firstGroup.locator('.terminal-card').first();
  await cmdDetails.locator('> summary').click();
  const terminalText = await cmdDetails.innerText();
  assert.match(terminalText, /\/usr\/bin\/true/);
  assert.match(terminalText, /command completed/);
  assert.match(terminalText, /all checks passed/);

  // 6. Test two-level model + reasoning effort picker (no "follow desktop" option),
  // 3-mode bidirectional permission picker, and image upload + display.
  await phonePage.locator('#btn-model-picker').click();
  await phonePage.locator('#model-popover:not(.hidden)').waitFor({ timeout: 8000 });
  assert.equal(await phonePage.locator('#model-popover .mp-row[data-model=""]').count(), 0, 'no follow-desktop placeholder');
  await phonePage.locator('#model-popover .mp-row[data-model="codex/gpt-6.3-astra"]').click();
  // Level 2 reasoning effort submenu opens with back button and effort rows.
  await phonePage.locator('#model-popover .mp-subhead .mp-back').waitFor({ state: 'visible', timeout: 5000 });
  await phoneShot('phone-model-submenu');
  await phonePage.locator('#model-popover .mp-row[data-effort="max"]').click();
  await phonePage.locator('#model-popover.hidden').waitFor({ state: 'attached', timeout: 5000 });

  await phonePage.locator('#btn-permission-picker').click();
  await phonePage.locator('#permission-popover:not(.hidden)').waitFor({ timeout: 8000 });
  assert.equal(await phonePage.locator('#permission-popover .perm-row').count(), 3, 'exact 3 synced permission modes');
  assert.equal(await phonePage.locator('#permission-popover .perm-row[data-perm="default"]').count(), 0);
  await phoneShot('phone-perm-popover');
  await phonePage.locator('#permission-popover .perm-row[data-perm="auto"]').click();
  assert.match(await phonePage.locator('#model-trigger-label').innerText(), /GPT-6\.3 Astra/);
  assert.equal(await phonePage.locator('#model-effort-badge').innerText(), '最大');
  assert.equal(await phonePage.locator('#perm-trigger-label').innerText(), '自动');
  assert.equal(
    phoneRequests.some((r) => r.method === 'POST' && r.pathname.endsWith('/settings')),
    true,
    'selecting model/effort/permission must sync back via POST /settings',
  );

  // Upload a valid 1x1 PNG image and send it along with the file-change request.
  const pngPath = join(dir, 'sample.png');
  writeFileSync(
    pngPath,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  );
  await phonePage.locator('#image-input').setInputFiles(pngPath);
  await phonePage.locator('#composer-attachments .att-thumb img').waitFor({ state: 'visible', timeout: 8000 });
  await phonePage.locator('#message').fill('请修改文件');
  await phonePage.locator('#send:not([disabled])').waitFor({ timeout: 8000 });
  await phonePage.locator('#send').click();
  await phonePage.locator('#files-changed-card').waitFor({ state: 'visible', timeout: 8000 });
  await phonePage.locator('#stop').waitFor({ state: 'hidden', timeout: 8000 });
  assert.equal(await phonePage.locator('#log .file-change').count(), 0, 'file changes must not render inline in #log');
  const lastTurn = phonePage.locator('#log .turn-block').last();
  // Uploaded image is persisted locally and served back via /api/media/<id> and rendered inside the bubble.
  const renderedImg = lastTurn.locator('.userMessage .msg-media img').first();
  await renderedImg.waitFor({ state: 'visible', timeout: 8000 });
  assert.match(await renderedImg.getAttribute('src'), /^\/api\/media\//);
  await phonePage.waitForFunction(
    () => {
      const img = document.querySelector('#log .turn-block:last-child .userMessage .msg-media img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    },
    { timeout: 8000 },
  );
  // Clicking the image opens the fullscreen Lightbox and closes cleanly.
  await renderedImg.click();
  await phonePage.locator('#lightbox:not(.hidden)').waitFor({ timeout: 5000 });
  await phonePage.locator('#btn-lightbox-close').click();
  await phonePage.locator('#lightbox.hidden').waitFor({ state: 'attached', timeout: 5000 });

  assert.match(await lastTurn.locator('.step-group-title').innerText(), /读取 1 个文件/);
  assert.match(await lastTurn.locator('.agentMessage h2').innerText(), /变更总结/);
  assert.equal(await lastTurn.locator('.agentMessage table').count(), 1);
  assert.equal(await lastTurn.locator('.agentMessage .md-file-chip').count(), 1);
  assert.match(await lastTurn.locator('.agentMessage .md-file-chip').textContent(), /README\.md:1-2/);
  assert.equal(await lastTurn.locator('.agentMessage .md-task-box.checked').count(), 2);
  assert.ok((await lastTurn.locator('.agentMessage .code-block .hl-k').count()) >= 1, 'code block should be syntax highlighted');
  await phonePage.locator('#files-changed-card > summary').click();
  await phonePage.locator('#files-changed-list .file-change summary').click();
  const fileDiffText = await phonePage.locator('#files-changed-list .file-change').innerText();
  assert.match(fileDiffText, /README\.md/);
  assert.equal(await phonePage.locator('#files-changed-list .file-change .file-path-name').textContent(), 'README.md');
  assert.match(fileDiffText, /旧内容/);
  assert.match(fileDiffText, /新内容/);
  assert.equal(await phonePage.locator('#files-changed-list .diff-line.ins').count(), 1);
  assert.equal(await phonePage.locator('#files-changed-list .diff-line.del').count(), 1);
  await phoneShot('phone-chat-light');

  // Verify light/dark theme toggle from the sidebar header works cleanly.
  await phonePage.locator('#btn-back').click();
  await phonePage.locator('#sidebar #btn-theme').click();
  await phonePage.locator('#conv-list .conv-item').first().click();
  await delay(180);
  await phoneShot('phone-chat-dark');

  // 7. Verify fake App Server NDJSON log received config/batchWrite (bidirectional sync),
  // turn/start (with model, effort, permission, localImage), turn/steer, and thread/queue/add.
  const recv = readFakeRecv();
  const configWrites = recv.filter((m) => m.method === 'config/batchWrite');
  assert(
    configWrites.some((m) => m.params?.edits?.some((e) => e.keyPath === 'model' && e.value === 'codex/gpt-6.3-astra')),
    'fake App Server must receive config/batchWrite for synced model',
  );
  assert(
    configWrites.some((m) => m.params?.edits?.some((e) => e.keyPath === 'model_reasoning_effort' && e.value === 'max')),
    'fake App Server must receive config/batchWrite for synced effort',
  );
  const starts = recv.filter((m) => m.method === 'turn/start');
  const steers = recv.filter((m) => m.method === 'turn/steer');
  const queues = recv.filter((m) => m.method === 'thread/queue/add');
  assert(
    starts.some((m) => m.params?.input?.some((i) => i.type === 'text' && i.text === '请执行并审批')),
    'fake App Server must receive turn/start for first message',
  );
  const richStart = starts.find((m) => m.params?.input?.some((i) => i.type === 'text' && i.text === '请修改文件'));
  assert(richStart, 'fake App Server must receive turn/start for file change message');
  assert.equal(richStart.params.model, 'codex/gpt-6.3-astra');
  assert.equal(richStart.params.effort, 'max');
  assert.equal(richStart.params.approvalPolicy, 'on-request');
  assert.equal(richStart.params.sandboxPolicy?.type, 'workspaceWrite');
  assert(
    richStart.params.input.some((i) => i.type === 'localImage' && typeof i.path === 'string'),
    'uploaded image must be forwarded to App Server as localImage',
  );
  assert(
    steers.some((m) => m.params?.expectedTurnId && m.params?.input?.[0]?.text === '请优先检查日志'),
    'fake App Server must receive turn/steer with expectedTurnId',
  );
  assert(
    queues.some((m) => m.params?.input?.[0]?.text === '完成后整理摘要'),
    'fake App Server must receive thread/queue/add for queued message',
  );

  // Opening an expired pairing link while already holding a valid Cookie stays paired.
  await phonePage.goto('about:blank');
  await phonePage.goto(phone + '/#pair=' + 'a'.repeat(43));
  await phonePage.locator('#status:has-text("在线")').waitFor({ timeout: 8000 });
  assert.equal(await phonePage.locator('#pair-gate').isHidden(), true);

  await phonePage.context().clearCookies();
  await phonePage.goto('about:blank');
  await phonePage.goto(phone + '/#pair=' + 'a'.repeat(43));
  await phonePage.locator('#pair-gate').waitFor();
  assert.match(await phonePage.locator('#notice').innerText(), /配对链接已失效/);
  assert(!scopedLink.includes('#pair=' + 'a'.repeat(43)));
  await phonePage.close();

  // 8. Unscoped mobile pairing (main panel): test starting a brand-new conversation from mobile.
  await open('panel');
  await frame('panel').locator('#qr-svg rect').first().waitFor({ timeout: 8000 });
  const unscopedLink = await frame('panel').locator('#link').innerText();
  const unscopedPhone = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'zh-CN' });
  const unscopedReqs = [];
  unscopedPhone.on('pageerror', (error) => errors.push('unscoped-phone: ' + error.message));
  unscopedPhone.on('request', (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith('/api/')) unscopedReqs.push({ method: req.method(), pathname, body: req.postData() || '' });
  });
  await unscopedPhone.goto(unscopedLink);
  await unscopedPhone.locator('#status:has-text("在线")').waitFor({ timeout: 8000 });
  // New sessions are created from the home sidebar, never from the conversation header.
  assert.equal(await unscopedPhone.locator('#btn-new-conv-chat').count(), 0);
  await unscopedPhone.locator('#btn-back').click();
  await unscopedPhone.locator('#btn-new-conv').waitFor({ state: 'visible', timeout: 5000 });
  await unscopedPhone.locator('.ws-group-new').first().waitFor({ state: 'visible', timeout: 5000 });

  // Tap "+ 新建会话" FAB -> opens Draft Canvas with workspace picker, no modal popup.
  await unscopedPhone.locator('#btn-new-conv').click();
  await unscopedPhone.locator('#draft-canvas').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await unscopedPhone.locator('#thread-title').innerText(), '新会话');
  await unscopedPhone.locator('#btn-workspace-picker').click();
  await unscopedPhone.locator('#workspace-popover:not(.hidden)').waitFor({ timeout: 5000 });
  // First option allows starting a conversation without selecting a workspace/project.
  const noWorkspaceRow = unscopedPhone.locator('#workspace-popover-list .ws-pick-row[data-ws-none="1"]');
  await noWorkspaceRow.waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await noWorkspaceRow.innerText(), /不在项目中工作/);
  await noWorkspaceRow.click();
  await unscopedPhone.locator('#workspace-popover.hidden').waitFor({ state: 'attached', timeout: 5000 });
  assert.equal(await unscopedPhone.locator('#ws-trigger-label').innerText(), '不在项目中工作');
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await unscopedPhone.screenshot({ path: join(shots, 'phone-new-draft.png') });
  }

  // Sending the first prompt from Draft Canvas creates the thread via POST /api/threads with cwd: null and streams the reply.
  await unscopedPhone.locator('#message').fill('手机发起的新会话消息');
  await unscopedPhone.locator('#send:not([disabled])').waitFor({ timeout: 5000 });
  await unscopedPhone.locator('#send').click();
  await unscopedPhone.locator('#draft-canvas').waitFor({ state: 'hidden', timeout: 8000 });
  await unscopedPhone.locator('#log .turn-block .userMessage').first().waitFor({ timeout: 8000 });
  assert.match(await unscopedPhone.locator('#log .turn-block .userMessage').first().innerText(), /手机发起的新会话消息/);
  await unscopedPhone.locator('#log .agentMessage').first().waitFor({ timeout: 8000 });
  assert.match(await unscopedPhone.locator('#log .agentMessage').first().innerText(), /手机收到的回复/);
  const createReq = unscopedReqs.find((r) => r.method === 'POST' && r.pathname === '/api/threads');
  assert.ok(createReq, 'draft send must POST /api/threads to create a new conversation');
  assert.equal(JSON.parse(createReq.body).cwd, null, 'projectless draft must send cwd: null');
  const fakeLogText = readFileSync(join(runtime, 'fake-app.log'), 'utf8');
  const nonEphemeralStarts = fakeLogText
    .split('\n')
    .filter((line) => line.startsWith('recv '))
    .map((line) => JSON.parse(line.slice(5)))
    .filter((msg) => msg.method === 'thread/start' && msg.params?.ephemeral === false);
  assert.ok(nonEphemeralStarts.length >= 1, 'fake App Server must receive thread/start');
  assert.ok(
    String(nonEphemeralStarts.at(-1).params.cwd || '').startsWith(scratchDir + '/'),
    'projectless thread/start must use isolated scratch directory instead of defaultCwd or /',
  );
  // New session also appears in the sidebar list.
  await unscopedPhone.locator('#btn-back').click();
  await unscopedPhone.waitForFunction(
    () => document.querySelectorAll('#conv-list .conv-item').length >= 2,
    { timeout: 8000 },
  );
  await unscopedPhone.close();

  // The pairing secrets exist only in the panel: no tool argument or stdout holds them.
  const args = JSON.stringify(calls.map((c) => c.args));
  for (const value of [secret, code, secret2, code2]) {
    assert(!args.includes(value), 'the pairing secret never leaves the panel');
    assert(!buffer.includes(value));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(external, [], 'the panel loads nothing from the network');
  console.log('Browser checks passed.');
} finally {
  await browser?.close().catch(() => {});
  site.closeAllConnections();
  site.close();
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.stdin.end();
    await exited;
  }
  try {
    const pid = JSON.parse(readFileSync(join(runtime, 'bridge.json'), 'utf8')).pid;
    process.kill(pid, 'SIGTERM');
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch {
        break;
      }
      await delay(100);
    }
  } catch {}
  if (process.env.LAN_DEBUG) {
    try {
      console.log('FAKE_LOG', readFileSync(join(runtime, 'fake-app.log'), 'utf8'));
    } catch {}
    try {
      console.log('GATEWAY_LOG', readFileSync(join(runtime, 'gateway.log'), 'utf8'));
    } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
}
