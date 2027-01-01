// Negative control. No GUI, account, live conversation or real model.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, openSync, closeSync, writeSync, readSync, rmSync, constants } from 'node:fs';
import { StdioClient } from '../src/stdio-client.mjs';
import assert from 'node:assert/strict';
if (process.argv.includes('--primary')) {
  const downstream = new PassThrough();
  downstream.on('data', (chunk) => process.stdout.write(chunk));
  const input = process.stdin;
  new StdioClient({
    desktopInput: input,
    desktopOutput: new PassThrough(),
    serverInput: downstream,
    serverOutput: new PassThrough(),
  });
  input.once('data', () => setImmediate(() => process.send('consumed')));
} else {
  const dir = mkdtempSync('/private/tmp/bridge-frame-');
  let fd, primary;
  try {
    execFileSync('/usr/bin/mkfifo', [dir + '/input']);
    fd = openSync(dir + '/input', constants.O_RDWR | constants.O_NONBLOCK);
    primary = spawn(process.execPath, [import.meta.filename, '--primary'], {
      stdio: [fd, 'pipe', 'inherit', 'ipc'],
    });
    const output = [];
    primary.stdout.on('data', (chunk) => output.push(chunk));
    const full = Buffer.from('{"method":"test/progress","params":{"text":"abcdef"}}\n');
    const received = once(primary, 'message', { signal: AbortSignal.timeout(5000) });
    writeSync(fd, full.subarray(0, 31));
    await received;
    const exited = once(primary, 'close');
    primary.kill('SIGKILL');
    await exited;
    assert.equal(output.length, 0);
    const next = Buffer.from('{"method":"test/next"}\n');
    writeSync(fd, Buffer.concat([full.subarray(31), next]));
    const raw = Buffer.alloc(256);
    const bytes = readSync(fd, raw);
    const [partial, complete] = raw.subarray(0, bytes).toString().split('\n');
    assert.equal(partial, full.subarray(31).toString().trim());
    assert.throws(() => JSON.parse(partial));
    assert.equal(JSON.parse(complete).method, 'test/next');
    console.log('LIMIT: inherited pipe lost 31 consumed bytes. Next complete RPC is readable.');
  } finally {
    if (primary?.pid && primary.exitCode === null && !primary.signalCode) primary.kill('SIGKILL');
    if (fd != null) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}
