// Two independent profiles. Never send a message or signal to a pre-existing app.
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { demo } from '../src/demo.mjs';
import { DesktopSession } from '../src/desktop-session.mjs';
import { promisify } from 'node:util';
import { createDesktopLab, prepareCleanup } from '../../research/desktop-lab.mjs';

const daemon = process.argv.includes('--daemon');
const snapshots = [];
const root = mkdtempSync('/private/tmp/codex-lan-probe-');
let link, start;
const session = new DesktopSession({
  socket: root + '/server-0.sock',
  report: (m) => {
    link = m.link;
  },
});
const watch = spawn('.build/codex-watch');
createInterface({ input: watch.stdout }).on('line', (line) => {
  const pids = JSON.parse(line);
  snapshots.push(pids);
  // Restrict the lifecycle test to the newly created test profile.
  const selected = pids.filter((pid) => !snapshots[0].includes(pid) && desktop?.pids().includes(pid));
  session.observe(selected);
  if (!daemon && session.pid && !start) start = session.share(lab.threadId).catch((e) => e);
});
let desktop, lab;
try {
  for (let i = 0; i < 100 && !snapshots.length; i++) await delay(50);
  assert(snapshots.length, 'macOS observer did not start');
  lab = await demo();
  symlinkSync(lab.endpoint.slice('ws+unix://localhost'.length, -5), root + '/server-0.sock');
  desktop = await createDesktopLab(
    root,
    'ws+unix://localhost' + root + '/server-0.sock:/rpc',
    lab.threadId,
    { daemon },
  );
  if (daemon) {
    const { stdout: version } = await promisify(execFile)('codex', ['app-server', 'daemon', 'version'], {
      env: { HOME: root, CODEX_HOME: root, PATH: process.env.PATH },
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    });
    console.log('Isolated control socket:', JSON.parse(version));
  }
  const before = desktop.status().handshakes;
  await desktop.launch();
  const [pid] = desktop.pids();
  assert(pid && !snapshots[0].includes(pid));
  assert(snapshots.at(-1).includes(pid));
  console.log('Native desktop connections after version probe:', desktop.status().handshakes - before);
  const mcp = await lab.owner.request('mcpServerStatus/list', {
    serverName: 'codex_app',
    detail: 'toolsAndAuthOnly',
    limit: 10,
  });
  const entry = mcp.data.find((s) => s.name === 'codex_app');
  console.log('Shared service desktop tools:', Object.keys(entry?.tools ?? {}).length);
  let origin, oldCookie;
  if (!daemon) {
    assert(desktop.status().responses.includes('initialize OK'));
    assert(start);
    assert.equal(await start, undefined);
    const url = new URL(link);
    origin = url.origin;
    const paired = await fetch(origin + '/api/pair', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: url.hash.split('=')[1] }),
    });
    assert.equal(paired.status, 200);
    oldCookie = paired.headers.get('set-cookie').split(';')[0];
    const pending = await (
      await fetch(origin + '/api/threads/' + lab.threadId + '/approvals', {
        headers: { cookie: oldCookie },
      })
    ).json();
    assert.equal(pending.data.length, 1);
    assert.equal(pending.data[0].command, lab.pending.params.command);
    const stream = await fetch(origin + '/api/events?threadId=' + lab.threadId, {
      headers: { cookie: oldCookie },
    });
    const reader = stream.body.getReader();
    await reader.read();
    start = reader.read().then(
      (v) => v.done,
      () => true,
    );
    console.log('PASS: attached to pending synthetic task and paired on app launch');
  }
  await desktop.close();
  desktop = null;
  for (let i = 0; i < 50 && snapshots.at(-1).includes(pid); i++) await delay(100);
  assert.deepEqual(snapshots.at(-1), snapshots[0]);
  if (!daemon) {
    assert(!session.pid);
    assert(!link && !session.gateway);
    assert(await start);
    await assert.rejects(
      fetch(origin + '/api/health', {
        headers: { cookie: oldCookie },
        signal: AbortSignal.timeout(2000),
      }),
    );
    assert((await lab.owner.request('thread/loaded/list', {})).data.includes(lab.threadId));
    console.log('PASS: stream and port closed, original App Server still owns task');
  }
  console.log('NSWorkspace PID snapshots:', snapshots);
} finally {
  watch.kill();
  await session.revoke();
  await desktop?.close();
  await lab?.close();
  prepareCleanup(root);
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
