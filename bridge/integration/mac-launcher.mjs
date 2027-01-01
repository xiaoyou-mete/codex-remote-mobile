import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const cmd = (bin, args) => execFileSync(bin, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
const script = resolve('src/mac.mjs'),
  helper = resolve('.build/codex-watch');
function processes() {
  return cmd('/bin/ps', ['-axww', '-o', 'pid=,ppid=,args='])
    .split('\n')
    .flatMap((line) => {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
      if (!m) return [];
      if (m[3] === process.execPath + ' ' + script)
        return [{ pid: Number(m[1]), parent: Number(m[2]), type: 'bridge' }];
      if (m[3] === helper + ' --menu')
        return [{ pid: Number(m[1]), parent: Number(m[2]), type: 'watch' }];
      return [];
    });
}
const before = processes();
assert.equal(before.length, 0, 'Close the test launcher first');
cmd('/usr/bin/open', ['-g', resolve('Codex Bridge.app')]);
let pid;
try {
  let list = [];
  for (let i = 0; i < 40; i++) {
    await delay(300);
    list = processes();
    if (list.some((p) => p.type === 'watch')) break;
  }
  pid = list.find((p) => p.type === 'bridge')?.pid;
  assert(pid, 'launcher missing');
  await delay(1000);
  list = processes();
  assert(
    list.some((p) => p.type === 'watch' && p.parent === pid),
    'menu observer missing',
  );
  for (const p of list) {
    try {
      cmd('/usr/sbin/lsof', ['-a', '-p', String(p.pid), '-iTCP', '-sTCP:LISTEN']);
      assert.fail('Unexpected listener');
    } catch (e) {
      if (e.status !== 1) throw e;
    }
  }
  console.log('PASS: Launch Services started menu helper without opening a TCP listener');
} finally {
  if (pid && processes().some((p) => p.pid === pid && p.type === 'bridge')) process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 20 && processes().length; i++) await delay(200);
  assert.equal(processes().length, 0, 'expected the helper to exit');
}
