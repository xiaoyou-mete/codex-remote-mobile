// Test only. All API calls and signals are scoped to a freshly created profile.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, statSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { demo } from '../src/demo.mjs';
import { AppServerClient } from '../src/app-server-client.mjs';
import { DesktopSession } from '../src/desktop-session.mjs';
import { prepareCleanup, testProcesses } from '../../research/desktop-lab.mjs';

const desktop = process.argv.includes('--desktop');
const diagnose = desktop && process.argv.includes('--diagnose');
const stock = process.argv.includes('--stock');
assert(!(desktop && stock));
const app = '/Applications/ChatGPT.app';
const shipped = app + '/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const cli = realpathSync(
  stock
    ? app + '/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
    : resolve('.build/dual/codex-rust-v0.180.0-alpha.5.1/codex-rs/target/debug/codex'),
);
const lab = await demo({ modelOnly: true });
const root = lab.dir;
const profile = root + '/desktop',
  marker = '--user-data-dir=' + profile;
const env = {
  HOME: root,
  CODEX_HOME: root,
  TMPDIR: root + '/tmp',
  PATH: process.env.PATH,
  CODEX_BRIDGE_TEST_DUAL: '1',
  NO_PROXY: '127.0.0.1,localhost',
};
let service, browser, mobile, socket, owner, serverPid, nativePid, watch, session, running;
const messages = [];
const until = async (fn, name, ms = 15000) => {
  const end = Date.now() + ms;
  do {
    const result = await fn();
    if (result) return result;
    await delay(30);
  } while (Date.now() < end);
  throw Error('Timeout: ' + name);
};
function stdioOwner(child, inbox = messages) {
  let id = 0;
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => inbox.push(JSON.parse(line)));
  const write = (m) => child.stdin.write(JSON.stringify(m) + '\n');
  return {
    async request(method, params, duringFrame) {
      const key = ++id;
      const frame = { id: key, method, params };
      if (duringFrame) {
        const bytes = Buffer.from(JSON.stringify(frame) + '\n');
        assert(bytes.length > 31);
        child.stdin.write(bytes.subarray(0, 31));
        await delay(80);
        await duringFrame();
        child.stdin.write(bytes.subarray(31));
      } else write(frame);
      const reply = await until(() => inbox.find((m) => m.id === key && !m.method), method);
      assert(!reply.error, method + ' error ' + reply.error?.code);
      return reply.result;
    },
    async connect() {
      await this.request('initialize', {
        clientInfo: { name: 'dual_stdio_fixture', version: '1' },
        capabilities: { experimentalApi: true },
      });
      write({ method: 'initialized' });
    },
    close() {
      child.stdin.end();
    },
  };
}
async function fallback(block) {
  const args = block
    ? [
        '/bin/sh',
        [
          '-c',
          '/bin/mkdir "$CODEX_HOME/side-$$.sock" && exec "$1" app-server --stdio',
          'fixture',
          cli,
        ],
      ]
    : [cli, ['app-server', '--stdio']];
  const child = spawn(...args, {
    cwd: root,
    env: { ...env, CODEX_BRIDGE_TEST_DUAL: block ? '1' : '0' },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  child.stdin.on('error', () => {});
  const probe = stdioOwner(child, []);
  try {
    await probe.connect();
    const path = root + '/side-' + child.pid + '.sock';
    assert(block ? statSync(path).isDirectory() : !existsSync(path));
    assert.deepEqual((await probe.request('thread/loaded/list', {})).data, []);
    probe.close();
    await until(() => child.exitCode !== null, 'fallback exit');
    assert.equal(child.exitCode, 0);
    console.log('PASS: stdio works when optional listener is', block ? 'blocked' : 'disabled');
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}
const api = (path) => new AppServerClient({ endpoint: 'ws+unix://localhost' + path + ':/rpc' });
function fixtureChild(pid) {
  if (!testProcesses(marker).includes(nativePid)) return false;
  for (let depth = 0; depth < 7 && pid > 1; depth++) {
    if (pid === nativePid) return true;
    let row;
    try {
      row = execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'ppid=,comm='], {
        encoding: 'utf8',
      }).trim();
    } catch {
      return false;
    }
    const [, parent, bin] = row.match(/^(\d+)\s+(.+)$/) ?? [];
    if (!depth && bin !== cli) return false;
    pid = Number(parent);
  }
  return false;
}
async function desktopOwner() {
  mkdirSync(profile, { mode: 0o700 });
  // Select the lab server only. Desktop startup checks and helper commands
  // still belong to the bundled CLI. exec leaves no relaying process.
  const choose = root + '/cli';
  const quoted = (path) => "'" + path.replaceAll("'", "'\\''") + "'";
  writeFileSync(
    choose,
    `#!/bin/sh
case " $* " in
  *" --startup-"*|*" --print-startup-config "*) ;;
  *" app-server "*) exec ${quoted(cli)} "$@" ;;
esac
exec ${quoted(shipped)} "$@"
`,
    { mode: 0o700 },
  );
  assert.deepEqual(testProcesses(marker), []);
  watch = spawn('.build/codex-watch');
  createInterface({ input: watch.stdout }).on('line', (line) => {
    running = JSON.parse(line);
    session?.observe(running.filter((p) => p === nativePid));
  });
  await until(() => running, 'NSWorkspace baseline');
  const baseline = running;
  execFileSync(
    '/usr/bin/open',
    [
      '-n',
      '-g',
      '-j',
      '--env',
      'CODEX_HOME=' + root,
      '--env',
      'CODEX_ELECTRON_USER_DATA_PATH=' + profile,
      '--env',
      'CODEX_CLI_PATH=' + choose,
      '--env',
      'CODEX_BRIDGE_TEST_DUAL=1',
      '--env',
      'NO_PROXY=127.0.0.1,localhost',
      app,
      '--args',
      marker,
    ],
    { timeout: 12000, stdio: 'ignore' },
  );
  nativePid = await until(() => testProcesses(marker)[0], 'native launch');
  assert(!baseline.includes(nativePid));
  await until(() => running.includes(nativePid), 'NSWorkspace launch');
  // Give the native client time to initialize and configure its own tools first.
  await delay(6500);
  let attempts = 0;
  const seenSockets = new Set();
  const statuses = new Set();
  await until(
    async () => {
      for (const name of readdirSync(root)) {
        const match = /^side-(\d+)\.sock$/.exec(name);
        if (!match) continue;
        const belongs = fixtureChild(Number(match[1]));
        if (!seenSockets.has(name)) {
          seenSockets.add(name);
          console.log('Isolated API candidate', match[1], 'verified native process tree', belongs);
        }
        if (!belongs) continue;
        const probe = new DesktopSession({ socket: root + '/' + name });
        probe.observe(running.filter((p) => p === nativePid));
        try {
          await probe.prepare();
          if (!probe.prepared || !running.includes(nativePid)) {
            if (!statuses.has('not ready'))
              console.log('API not ready', !!probe.prepared, running.includes(nativePid));
            statuses.add('not ready');
            continue;
          }
          assert(!probe.gateway);
          const names = await tools(probe.prepared, undefined, statuses);
          if (!names.length && !(diagnose && statuses.has('desktop-tools-error'))) continue;
          if (!probe.prepared || !running.includes(nativePid)) continue;
          socket = probe.socket;
          serverPid = Number(match[1]);
          session = probe;
          owner = probe.prepared;
          console.log(
            'PASS: NSWorkspace detected isolated desktop, independent API initialized, no gateway or sharing',
          );
          return true;
        } catch (e) {
          if (++attempts === 1) console.log('Transient launch error', e.name, e.code);
        } finally {
          if (session !== probe) await probe.revoke();
        }
      }
      await delay(500);
    },
    'desktop stdio server with read_thread',
    38000,
  );
  const types = execFileSync(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(serverPid), '-d', '0,1', '-Fft'],
    { encoding: 'utf8' },
  );
  assert.match(types, /f0\nt(PIPE|unix)/i);
  assert.match(types, /f1\nt(PIPE|unix)/i);
  console.log(
    'PASS: both native stdio descriptors are connected on the server with the API listener',
  );
}
async function tools(client, threadId, statuses) {
  const { data } = await client.request('mcpServerStatus/list', {
    threadId,
    serverName: 'codex_app',
    detail: 'toolsAndAuthOnly',
  });
  const app = data.find((e) => e.name === 'codex_app');
  if (statuses) {
    if (app?.toolsError) statuses.add('desktop-tools-error');
    const status = JSON.stringify({
      entries: data.length,
      app: !!app,
      tools: Object.keys(app?.tools ?? {}).length,
      read: !!app?.tools?.read_thread,
      state: app?.runtimeStatus,
      error: app?.toolsError
        ? String(app.toolsError)
            .slice(0, 85)
            .replace(/[A-Za-z0-9_=-]{16,}/g, '...')
        : undefined,
    });
    if (!statuses.has(status)) console.log('Desktop tool status', status);
    statuses.add(status);
  }
  if (!app?.tools?.read_thread || app.toolsError) return [];
  return Object.keys(app.tools).sort();
}
async function startBridge(threadId) {
  mobile = spawn(
    process.execPath,
    ['src/main.mjs', '--socket', socket, '--thread', threadId, '--port', '0'],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      env: { PATH: process.env.PATH, HOME: root },
    },
  );
  let link;
  createInterface({ input: mobile.stdout }).on('line', (l) => {
    if (/^http:\/\/127\.0\.0\.1:\d+\/#pair=[\w-]{43}$/.test(l)) link = l;
  });
  await until(() => {
    assert(mobile.exitCode === null);
    return link;
  }, 'pairing link');
  return link;
}
async function killBridge(link) {
  const exit = once(mobile, 'exit');
  assert(mobile.kill('SIGKILL'));
  assert.equal((await exit)[1], 'SIGKILL');
  mobile = null;
  await assert.rejects(
    fetch(new URL('/api/threads', link), { signal: AbortSignal.timeout(1500) }),
    (e) => e.cause?.code === 'ECONNREFUSED',
  );
}
try {
  assert.equal(statSync(root).mode & 0o777, 0o700);
  if (!desktop && !stock) {
    await fallback(false);
    await fallback(true);
  }
  if (desktop) await desktopOwner();
  else {
    socket = root + '/stock.sock';
    service = spawn(
      cli,
      ['app-server', ...(stock ? ['--listen', 'unix://' + socket] : ['--stdio'])],
      { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    service.stdin.on('error', () => {});
    service.stderr.resume();
    serverPid = service.pid;
    if (!stock) socket = root + '/side-' + serverPid + '.sock';
    await until(() => {
      assert.equal(service.exitCode, null);
      return existsSync(socket);
    }, 'API socket');
    owner = stock ? api(socket) : stdioOwner(service);
    await owner.connect();
  }
  if (desktop || stock) owner.on('message', (m) => messages.push(m));
  assert(statSync(socket).isSocket() && statSync(socket).uid === process.getuid());
  const created = await owner.request('thread/start', {
    cwd: root,
    modelProvider: 'fixture',
    sandbox: 'read-only',
    approvalPolicy: 'on-request',
    approvalsReviewer: 'user',
  });
  assert.equal(created.modelProvider, 'fixture');
  assert.equal(created.approvalsReviewer, 'user');
  const threadId = created.thread.id;
  const initial = desktop ? await tools(owner, threadId, new Set()) : [];
  if (desktop && !initial.length) {
    assert(diagnose, 'missing desktop tools');
    console.log('LIMIT: desktop MCP unavailable, checking API behavior only');
  }
  async function verify(waiting) {
    const { thread } = await owner.request('thread/read', {
      threadId,
      includeTurns: false,
    });
    assert.equal(thread.id, threadId);
    assert.equal(thread.status.type, waiting ? 'active' : 'idle');
    if (waiting) assert(thread.status.activeFlags.includes('waitingOnApproval'));
    if (!desktop) return;
    assert(fixtureChild(serverPid));
    if (!initial.length) return;
    const result = await owner.request('mcpServer/tool/call', {
      threadId,
      server: 'codex_app',
      tool: 'read_thread',
      arguments: { threadId, includeTurns: false },
    });
    const body = JSON.stringify([result.structuredContent, result.content]);
    assert(
      !result.isError &&
        body.includes(threadId) &&
        body.includes(waiting ? 'waitingOnApproval' : 'idle'),
    );
  }
  const turn = async () =>
    (
      await owner.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: '本机隔离测试', text_elements: [] }],
      })
    ).turn.id;
  const seen = (method, id) =>
    messages.filter(
      (m) =>
        m.method === method &&
        m.params?.threadId === threadId &&
        (!id || m.params.turnId === id || m.params.turn?.id === id),
    );
  const completion = async (id, status) =>
    assert.equal(
      (await until(() => seen('turn/completed', id)[0], 'completion')).params.turn.status,
      status,
    );
  const first = await turn();
  const pending = await until(
    () => seen('item/commandExecution/requestApproval', first)[0],
    'pending request',
  );
  assert.match(pending.params.command, /^(?:\/bin\/(?:bash|zsh|sh) -lc )?\/usr\/bin\/true$/);
  await verify(true);
  console.log(
    'PASS: pending before Bridge launch. Mode',
    desktop ? 'native desktop' : stock ? 'stock Unix control' : 'direct stdio',
    'server PID',
    serverPid,
    'desktop tools',
    initial.length,
  );
  let link = await startBridge(threadId);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  });
  page.setDefaultTimeout(10000);
  async function pair(url) {
    await page.goto(url);
    await page.locator('.approval').waitFor();
    assert(!page.url().includes('pair='));
    assert((await page.locator('.approval').innerText()).includes('/usr/bin/true'));
  }
  await pair(link);
  if (!stock && !desktop) {
    const reply = await owner.request('thread/read', { threadId, includeTurns: false }, () =>
      killBridge(link),
    );
    assert.equal(reply.thread.id, threadId);
    assert(reply.thread.status.activeFlags.includes('waitingOnApproval'));
    console.log('PASS: Bridge killed after 31 bytes of a stdio frame, full response recovered');
  } else await killBridge(link);
  await delay(350);
  await verify(true);
  assert.equal(seen('serverRequest/resolved').length, 0);
  link = await startBridge(threadId);
  await pair(link);
  await page.getByText('取消本轮', { exact: true }).click();
  await page.getByText('已中断', { exact: true }).waitFor();
  await completion(first, 'interrupted');
  assert(seen('serverRequest/resolved').some((m) => m.params.requestId === pending.id));
  assert(
    seen('item/completed', first).some(
      (m) => m.params.item.id === pending.params.itemId && m.params.item.status === 'declined',
    ),
  );
  await verify(false);
  console.log(
    'PASS: Bridge SIGKILL during approval, independent port closed, pending replay on fresh pairing, cancellation confirmed by owner',
  );
  await page.locator('#message').fill('手机追问');
  await page.locator('#send').click();
  await page.waitForFunction(() => {
    const text = document.querySelector('.agentMessage p')?.textContent;
    return text?.includes('消息') && !text.includes('可以继续追问');
  });
  await page
    .getByText('已收到消息。手机和 Codex 的连接正常，可以继续追问。', {
      exact: true,
    })
    .waitFor();
  await page.getByText('已完成', { exact: true }).waitFor();
  const second = await until(() => seen('turn/started')[1]?.params.turn.id, 'phone turn');
  await completion(second, 'completed');
  const chunks = seen('item/agentMessage/delta', second);
  assert(chunks.length > 1);
  console.log('PASS: mobile follow-up streamed, owner received', chunks.length, 'deltas');
  const third = await turn();
  const deltas = () => seen('item/agentMessage/delta', third);
  await until(() => deltas().length, 'first delta');
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.agentMessage p')].some(
      (p) => p.textContent.includes('这条回') && !p.textContent.includes('模拟模型'),
    ),
  );
  assert.equal(seen('turn/completed', third).length, 0);
  console.log('PASS: phone displayed a partial reply to an owner-initiated turn before completion');
  await killBridge(link);
  const atExit = deltas().length;
  await completion(third, 'completed');
  assert(deltas().length > atExit);
  await verify(false);
  await completion(await turn(), 'completed');
  await verify(false);
  assert.equal(lab.modelCalls(), 4);
  if (desktop) {
    if (!diagnose) assert(initial.length);
    assert.deepEqual(await tools(owner, threadId), initial);
  } else assert.equal(service.exitCode, null);
  console.log(
    'PASS: Bridge SIGKILL during stream,',
    deltas().length - atExit,
    'later deltas, same thread completed another turn, server PID',
    serverPid,
  );
  if (!desktop && !stock) {
    const observer = api(socket);
    await observer.connect();
    try {
      const gone = once(service, 'exit');
      owner.close();
      await until(() => service.exitCode !== null || service.signalCode, 'stdio shutdown');
      await gone;
      await until(() => !observer.initialized, 'API shutdown');
      console.log('PASS: closing stdio stopped service even with API connected');
    } finally {
      await observer.close();
    }
  }
} finally {
  await browser?.close();
  if (mobile?.exitCode === null) mobile.kill();
  if (!desktop && service?.exitCode === null) await owner?.close();
  if (service?.exitCode === null && !service.signalCode) {
    service.kill();
    await until(() => service.exitCode !== null || service.signalCode, 'fixture exit');
  }
  if (nativePid && testProcesses(marker).includes(nativePid)) {
    process.kill(nativePid, 'SIGTERM');
    await until(() => !testProcesses(marker).length, 'desktop exit');
  }
  watch?.kill();
  await session?.revoke();
  prepareCleanup(root);
  await lab.close();
}
