import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { demo } from '../src/demo.mjs';
import { DesktopSession } from '../src/desktop-session.mjs';
import { DesktopReader } from '../src/desktop-reader.mjs';
import { prepareCleanup, testProcesses } from '../../research/desktop-lab.mjs';

const lab = await demo({ modelOnly: true });
const profile = lab.dir + '/profile';
const marker = '--user-data-dir=' + profile;
const state = [];
const observer = spawn('.build/codex-watch');
const session = new DesktopSession({
  createReader: () => new DesktopReader({ home: lab.dir, codexHome: lab.dir }),
  report: (message) => state.push(message.state),
});
let baseline;
createInterface({ input: observer.stdout }).on('line', (line) => {
  const pids = JSON.parse(line);
  baseline ??= pids;
  const scoped = pids.filter((pid) => !baseline.includes(pid) && testProcesses(marker).includes(pid));
  session.observe(scoped);
  if (session.pid) void session.prepare();
});
async function until(fn) {
  for (let i = 0; i < 160; i++) {
    if (fn()) return;
    await delay(100);
  }
  throw Error('Timed out waiting for macOS lifecycle. States ' + state);
}
async function stopFixture() {
  const ids = testProcesses(marker);
  assert(ids.length <= 1);
  for (const id of ids)
    if (!baseline.includes(id) && testProcesses(marker).includes(id)) process.kill(id, 'SIGTERM');
  await until(() => !testProcesses(marker).length);
}
try {
  await until(() => baseline);
  assert.equal(testProcesses(marker).length, 0);
  mkdirSync(profile, { mode: 0o700 });
  // Only profile isolation. No CLI, daemon or transport overrides.
  execFileSync('/usr/bin/open', [
    '-n',
    '-g',
    '-j',
    '--env',
    'CODEX_HOME=' + lab.dir,
    '--env',
    'CODEX_ELECTRON_USER_DATA_PATH=' + profile,
    '/Applications/ChatGPT.app',
    '--args',
    marker,
  ]);
  await until(() => state.includes('standby'));
  assert(!session.gateway);
  assert(session.client.initialized);
  const pid = session.pid;
  assert(testProcesses(marker).includes(pid));
  await delay(1600);
  console.log(
    'PASS: Launch Services → NSWorkspace → independent read-only API, zero shared threads or gateway',
  );
  const reader = session.client;
  assert(reader.child.kill('SIGKILL'));
  await until(() => !session.client);
  assert(testProcesses(marker).includes(pid));
  assert.equal(session.pid, pid);
  await until(() => session.client?.initialized && session.client !== reader);
  assert(session.client.initialized && session.client !== reader);
  assert.equal(lab.modelCalls(), 0);
  console.log('PASS: after losing reader, same app PID, fresh reader initialized without any user task');
  await stopFixture();
  await until(() => !session.pid && !session.client);
  await session.ending;
  console.log('PASS: independent reader stopped on app exit');
} finally {
  observer.kill();
  await session.revoke();
  if (baseline) await stopFixture();
  prepareCleanup(lab.dir);
  await lab.close();
}
