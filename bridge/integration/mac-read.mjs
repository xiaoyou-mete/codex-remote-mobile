// Explicit local verification only. Never log the URL, thread ID, message content or names.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { DesktopSession, threadPattern } from '../src/desktop-session.mjs';
const id = process.env.CODEX_THREAD_ID;
if (!threadPattern.test(id)) throw Error('Run in the selected Codex task');
const pids = () => JSON.parse(execFileSync('.build/codex-watch', ['--once'], { encoding: 'utf8' }));
const before = pids();
let link;
const session = new DesktopSession({
  report: (m) => {
    link = m.link;
  },
});
session.observe(before);
try {
  assert(session.pid);
  await session.share(id);
  const url = new URL(link);
  const origin = url.origin;
  const path = '/api/threads/' + id;
  const headers = { origin, 'Content-type': 'application/json' };
  const post = (path, data) =>
    fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(data) });
  const pair = await post('/api/pair', { ticket: url.hash.split('=')[1] });
  assert.equal(pair.status, 200);
  headers.cookie = pair.headers.get('set-cookie').split(';')[0];
  const read = async (path) => {
    const r = await fetch(origin + path, { headers });
    assert.equal(r.status, 200);
    return r.json();
  };
  assert.deepEqual(
    (await read('/api/threads')).data.map((t) => t.id),
    [id],
  );
  const sample = async () => {
    const s = await read(path);
    assert(s.readOnly && !s.thread.status && s.thread.id === id);
    assert(s.turns.length && s.turns.every((t) => !t.status));
    console.log('Visible items:', s.turns.flatMap((t) => t.items).length, 'types:', [
      ...new Set(s.turns.flatMap((t) => t.items.map((i) => i.type))),
    ]);
    return s.sampledAt;
  };
  const first = await sample();
  await delay(1800);
  assert((await sample()) > first);
  assert.deepEqual(pids(), before);
  console.log(
    'PASS: native thread read via API, 2 fresh authenticated snapshots, desktop PIDs unchanged',
  );
} finally {
  await session.revoke();
}
