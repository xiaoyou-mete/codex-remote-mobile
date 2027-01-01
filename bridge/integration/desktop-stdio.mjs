import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { prepareCleanup, testProcesses } from '../../research/desktop-lab.mjs';
import { demo } from '../src/demo.mjs';
import { chromium } from 'playwright-core';

const app = '/Applications/ChatGPT.app';
const crash = process.argv.includes('--crash');
const cli = app + '/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const localControl = process.argv.includes('--local-control');
const serverCli = localControl
  ? realpathSync('.build/dual/codex-rust-v0.180.0-alpha.5.1/codex-rs/target/debug/codex')
  : cli;
const lab = await demo({ modelOnly: true });
const root = lab.dir;
const profile = root + '/profile',
  marker = '--user-data-dir=' + profile;
const shim = root + '/fixture-cli';
const script = fileURLToPath(
  new URL(crash ? './stdio-standby.mjs' : './stdio-host.mjs', import.meta.url),
);
const fixtureLauncher = root + '/stdio-launch';
const quote = (s) => "'" + s.replaceAll("'", "'\\''") + "'";
const launch = () => {
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert(!testProcesses(marker).length);
  mkdirSync(profile, { mode: 0o700 });
  execFileSync(
    '/usr/bin/open',
    [
      '-n',
      '-g',
      '-j',
      '--env',
      'CODEX_HOME=' + root,
      '--env',
      'NO_PROXY=127.0.0.1,localhost',
      '--env',
      'CODEX_ELECTRON_USER_DATA_PATH=' + profile,
      '--env',
      'CODEX_CLI_PATH=' + shim,
      app,
      '--args',
      marker,
    ],
    { timeout: 12000, stdio: 'ignore' },
  );
};
const messages = [];
let selected, browser, page, selectedSocket, failed;
async function exercise(phase, link) {
  if (phase === 'browser') {
    assert.match(link, /^http:\/\/127\.0\.0\.1:\d+\/#pair=[\w-]{43}$/);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: 'zh-CN',
    });
    page.setDefaultTimeout(9000);
    await page.goto(link);
    await page.locator('.approval').waitFor();
    assert(!page.url().includes('pair='));
    await page.reload();
    await page.locator('.approval').waitFor();
    assert((await page.locator('.approval').innerText()).includes('/usr/bin/true'));
    const sent = page.waitForResponse(
      (r) => r.url().includes('/api/approvals/') && r.request().method() === 'POST',
    );
    await page.getByText('取消本轮', { exact: true }).click();
    const answer = await sent;
    assert.equal(answer.status(), 202);
    await page.locator('.approval').waitFor({ state: 'detached' });
    await page.getByText('已中断', { exact: true }).waitFor();
    const stale = await page.evaluate(
      async (url) =>
        (
          await fetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ decision: 'cancel' }),
          })
        ).status,
      answer.url(),
    );
    assert.equal(stale, 409);
    console.log(
      'PASS: mobile Chrome paired after approval, refreshed, cancelled, stale action rejected',
    );
  } else {
    await page.locator('#message').fill('手机追问');
    await page.locator('#send').click();
    await page.waitForFunction(() => {
      const text = document.querySelector('.agentMessage p')?.textContent;
      return text?.includes('消息') && !text.includes('可以继续追问');
    });
    await page
      .getByText('已收到消息。手机和 Codex 的连接正常，可以继续追问。', { exact: true })
      .waitFor();
    await page.getByText('已完成', { exact: true }).waitFor();
    console.log('PASS: mobile Chrome rendered partial text and final reply');
  }
  selectedSocket.write('continue\n');
}
function belongsToFixture(pid) {
  const [ui] = testProcesses(marker);
  for (let n = 0; n < 6 && pid > 1; n++) {
    if (pid === ui) return true;
    const row = execFileSync('/bin/ps', ['-ww', '-p', String(pid), '-o', 'ppid=,comm='], {
      encoding: 'utf8',
    }).trim();
    const [, parent, bin] = row.match(/^(\d+)\s+(.+)$/) ?? [];
    if (n === 0 && bin !== serverCli) return false;
    pid = Number(parent);
  }
  return false;
}
const monitor = createServer((socket) => {
  socket.on('error', () => {});

  createInterface({ input: socket }).on('line', (line) => {
    const { link, ...m } = JSON.parse(line);
    messages.push(m);
    console.log(m);
    if (m.phase === 'tools' && m.readThread && !m.error) {
      let allowed = false;
      try {
        allowed = !selected && belongsToFixture(m.pid);
      } catch {}
      if (allowed) {
        selected = m.pid;
        selectedSocket = socket;
      }
      socket.write(allowed ? (crash ? 'crash\n' : 'run\n') : 'skip\n');
    }
    if (socket === selectedSocket && ['browser', 'approval'].includes(m.phase))
      exercise(m.phase, link).catch((e) => {
        failed = {
          phase: m.phase,
          reason: e.name,
          line: e.stack?.match(/desktop-stdio.mjs:(\d+)/)?.[1],
        };
      });
  });
});
async function shutdown() {
  await browser?.close();
  const pids = testProcesses(marker);
  assert(pids.length <= 1);
  for (const pid of pids) if (testProcesses(marker).includes(pid)) process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 60 && testProcesses(marker).length; i++) await delay(100);
  assert.deepEqual(testProcesses(marker), []);
  monitor.close();
  prepareCleanup(root);
  await lab.close();
}
try {
  monitor.listen(root + '/lab.sock');
  await once(monitor, 'listening');
  execFileSync('/usr/bin/clang', [
    '-Wall',
    '-Werror',
    'integration/stdio-launch.c',
    '-o',
    fixtureLauncher,
  ]);
  writeFileSync(
    shim,
    `#!/bin/sh
case " $* " in
  *" --startup-"*|*" --print-startup-config "*) ;;
  *" app-server "*) exec ` +
      (localControl ? ' /usr/bin/env CODEX_BRIDGE_TEST_DUAL=0 ' : '') +
      [fixtureLauncher, process.execPath, script, serverCli].map(quote).join(' ') +
      ` "$@";;
esac
exec ` +
      quote(cli) +
      ` "$@"
`,
    { mode: 0o700 },
  );
  launch();
  for (
    let i = 0;
    i < 480 &&
    !failed &&
    !(
      localControl &&
      !selected &&
      messages.some((m) => m.phase === 'tools' && m.listed && m.error)
    ) &&
    !messages.some((m) => m.pid === selected && (m.done || m.failed));
    i++
  )
    await delay(100);
  if (failed) throw Error(JSON.stringify(failed));
  assert.equal(testProcesses(marker).length, 1);
  console.log('Mock model requests:', lab.modelCalls());
  assert(selected, 'No verified desktop process with read_thread became ready');
  const accepted = messages.filter((m) => m.pid === selected);
  assert(accepted.some((m) => m.done));
  assert(accepted.some((m) => m.phase === 'approval' && m.resolved && m.interrupted && m.declined));
  assert(accepted.some((m) => m.phase === 'sse' && m.beforeCompletionMs > 0));
  assert(
    accepted.filter((m) => m.phase === 'thread-tools' && m.readThread).length === (crash ? 3 : 2),
  );
  assert.deepEqual(
    accepted
      .filter((m) => m.phase === 'desktop-read' && m.matched)
      .map((m) => [m.waiting, m.active, m.idle]),
    [
      [false, false, true],
      [true, true, false],
      [false, false, true],
      [false, false, true],
      ...(crash ? [[false, false, true]] : []),
    ],
  );
  assert.equal(lab.modelCalls(), crash ? 4 : 2);
  if (crash)
    assert(accepted.some((m) => m.phase === 'primary-killed' && m.continued > 0 && m.matched));
  if (crash)
    assert(
      accepted.some((m) => m.phase === 'relay-killed' && m.more > 0 && m.completed && m.portClosed),
    );
  assert(belongsToFixture(selected));
} finally {
  await shutdown();
}
