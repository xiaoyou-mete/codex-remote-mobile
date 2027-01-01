import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { EventEmitter } from 'node:events';
import { MobileGateway } from '../src/gateway.mjs';

test('HTTPS pairing with trusted IP certificate and secure session cookie', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'test.cnf'),
    '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n',
  );
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-config',
      'test.cnf',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem',
    ],
    { cwd: dir, stdio: 'pipe' },
  );
  const cert = readFileSync(join(dir, 'cert.pem'));
  const gateway = new MobileGateway(new EventEmitter(), {
    tls: { cert, key: readFileSync(join(dir, 'key.pem')) },
  });
  const { origin } = await gateway.listen();
  t.after(() => gateway.close());
  const ticket = new URL(gateway.pairingLink()).hash.split('=')[1];
  const result = await new Promise((resolve, reject) => {
    const req = request(
      origin + '/api/pair',
      { method: 'POST', ca: cert, headers: { origin, 'Content-Type': 'application/json' } },
      (res) => {
        res.resume();
        resolve(res);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ ticket }));
  });
  assert.equal(result.statusCode, 200);
  const [cookie] = result.headers['set-cookie'];
  assert.match(cookie, /^__Host-codexLAN=.*; Path=\/; HttpOnly; SameSite=Strict; .*; Secure$/);
  assert.doesNotMatch(cookie, /Domain=/i);
});
