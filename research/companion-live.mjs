// Read-only HTTP checks against a short-lived, stock Companion process.
// No desktop messages/approval decisions. Print counts only, never content or tokens.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';

const id = process.env.CODEX_THREAD_ID;
assert.match(id ?? '', /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i, 'Run in the selected native Codex thread');
const home = realpathSync(process.env.CODEX_HOME || join(homedir(), '.codex'));
const repo = new URL('../codex-lan-companion/', import.meta.url);
const db = new DatabaseSync(join(home, 'state_5.sqlite'), {readOnly: true});
const record = db.prepare('SELECT rollout_path FROM threads WHERE id=? AND archived=0').get(id);
db.close();
assert(record?.rollout_path, 'Current thread has no rollout');
assert(realpathSync(record.rollout_path).startsWith(join(home, 'sessions')+'/'));
const primary = join(home, 'ipc/ipc.sock');
const legacy = join(tmpdir(), 'codex-ipc', 'ipc-'+process.getuid()+'.sock');
const addr = '127.0.0.1';
const bind = createServer();
bind.listen(0, addr);
await once(bind, 'listening');
const port = bind.address().port;
await new Promise(resolve=>bind.close(resolve));
const token = randomBytes(32).toString('hex');
// Stock --readonly disables IPC initialization. Use the default, with a random
// credential kept in this process, so the real connectivity check can run.
const server = spawn(process.execPath, ['server.js','--codex-home',home,'--host',addr,'--port', String(port)], {
  cwd: repo, stdio: 'ignore',
  env: {PATH:process.env.PATH, HOME:homedir(), TMPDIR:tmpdir(), CODEX_LAN_TOKEN:token}
});
const exited = once(server, 'exit');
const stop = () => server.kill('SIGTERM');
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
const url = 'http://'+addr+':'+port;
const get = async endpoint => {
  const response = await fetch(url+endpoint, {
    headers: {'x-access-token':token}, redirect:'error', signal:AbortSignal.timeout(5000)
  });
  assert.equal(response.status,200,'GET '+endpoint.split('/')[2]+' failed with '+response.status);
  return response.json();
};
try {
  for (let retry=0;;retry++) {
    if (server.exitCode !== null) throw Error('Companion exited before health check');
    const r = await fetch(url+'/api/health',{redirect:'error',signal:AbortSignal.timeout(1000)}).catch(()=>null);
    if (r) { assert.equal(r.status,401); await r.body.cancel(); break; }
    if (retry===50) throw Error('Companion startup timeout');
    await wait(100);
  }
  const health = await get('/api/health');
  assert(health.authRequired && health.allowWrite);
  assert.equal(realpathSync(health.codexHome), home);
  console.log({authCheck:401, homeSocket:existsSync(primary), legacySocket:existsSync(legacy),
    selectedSocketExists:existsSync(health.codexIpcSocket)});
  const started = Date.now();
  let previous, initial;
  const span = Number(process.argv[2] || 20);
  assert(Number.isFinite(span) && span >= 1 && span <= 120);
  do {
    const {ipc} = await get('/api/debug/status');
    const data = await get('/api/threads/'+id+'/messages?limit=80');
    assert.equal(data.thread.id,id);
    assert.equal(realpathSync(data.file), realpathSync(record.rollout_path));
    const roles = {user:0,assistant:0,tool:0,other:0};
    for (const m of data.messages) roles[Object.hasOwn(roles,m.role)?m.role:'other']++;
    const report = {
      connected:!!ipc.connected, initialized:!!ipc.clientId, thinking:data.status.thinking,
      activeTurn:!!data.status.turnId, partial:!!data.partial, bytes:data.size, roles,
      visibleInteractions:data.messages.filter(m=>m.requiresDesktopAction).length,
      latestMessage:data.messages.at(-1)?.timestamp || null
    };
    initial ??= report;
    if (JSON.stringify(report)!==JSON.stringify(previous)) console.log(Math.round((Date.now()-started)/1000)+'s', JSON.stringify(report));
    previous = report;
    await wait(1000);
  } while (Date.now()-started<span*1000);
  console.log({rolloutGrew:previous.bytes>initial.bytes,
    messageTimestampChanged:initial.latestMessage!==previous.latestMessage});
} finally {
  stop();
  const timer = setTimeout(()=>server.kill('SIGKILL'),5500);
  await exited;
  clearTimeout(timer);
  console.log('Companion stopped.');
}
