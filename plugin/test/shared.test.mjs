// Shared-desktop mode: the LAN Bridge joins the desktop's forwarded App
// Server instead of spawning its own. Covers the real stdio forwarder with a
// fake CLI and the full MCP server/gateway path with a fake desktop observer.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { connectDesktopApp, scanObservers } from '../plugins/codex-lan-companion/lib/shared-app-server.mjs';

const plugin = new URL('../plugins/codex-lan-companion/', import.meta.url).pathname;
const fakeApp = new URL('./fixtures/fake-app-server.mjs', import.meta.url).pathname;
const digestOf = (secret) => createHash('sha256').update(secret).digest('hex');
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function waitFor(check, timeout = 8000, interval = 100) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(interval);
  }
  throw new Error('Timed out waiting for condition');
}

const haveClang = process.platform === 'darwin' && existsSync('/usr/bin/clang');

test(
  'the desktop stdio forwarder forwards the stream and exposes a shared observer',
  { skip: !haveClang },
  async (t) => {
    // Keep the socket path under the 104-byte sun_path limit.
    const dir = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'lan-s-'));
    const desktopDir = join(dir, 'desktop-bridge');
    const launcher = join(dir, 'stdio-launch');
    execFileSync('/usr/bin/clang', [
      '-Wall',
      '-Werror',
      '-O2',
      join(plugin, 'desktop', 'stdio-launch.c'),
      '-o',
      launcher,
    ]);
    const fakeCli = join(dir, 'fake-cli');
    writeFileSync(fakeCli, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeApp)} "$@"\n`, {
      mode: 0o700,
    });
    chmodSync(fakeCli, 0o700);

    const child = spawn(
      launcher,
      [process.execPath, join(plugin, 'desktop', 'observer.mjs'), fakeCli, 'app-server'],
      {
        env: { ...process.env, CODEX_LAN_DESKTOP_BRIDGE_DIR: desktopDir },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      rmSync(dir, { recursive: true, force: true });
    });
    let buffer = '';
    let next = 0;
    const waiting = new Map();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        const message = JSON.parse(line);
        const resolve = waiting.get(message.id);
        if (!resolve) continue;
        waiting.delete(message.id);
        resolve(message);
      }
    });
    const desktopRequest = (method, params = {}) =>
      new Promise((resolve) => {
        const id = ++next;
        waiting.set(id, resolve);
        child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      });

    const initialized = await desktopRequest('initialize', {
      clientInfo: { name: 'desktop-test', version: '1' },
      capabilities: { experimentalApi: true },
    });
    assert.equal(initialized.result.userAgent, 'fake-app-server');
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    assert.deepEqual((await desktopRequest('thread/loaded/list', {})).result.data, []);

    await waitFor(async () => {
      const { observers } = await scanObservers(desktopDir);
      return observers.some((observer) => observer.host && observer.ready);
    });
    const { app } = await connectDesktopApp({ dir: desktopDir, waitMs: 1000 });
    const started = await app.request('thread/start', { cwd: dir });
    assert.match(started.thread.id, /^t-/);
    // The desktop still receives its own responses while the observer issues
    // prefixed requests on the same stdio connection.
    const listed = await desktopRequest('thread/loaded/list', {});
    assert.deepEqual(listed.result.data, [started.thread.id]);
    app.close();
    child.stdin.end();
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  },
);

function createFakeObserver(dir, cwd, scratchDir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sockPath = join(dir, 'observer-4242.sock');
  const threads = new Map([
    ['desktop-1', { id: 'desktop-1', cwd, name: '桌面会话', preview: '来自桌面的会话', ephemeral: false, status: { type: 'idle' } }],
    [
      'desktop-2',
      {
        id: 'desktop-2',
        cwd: scratchDir ? join(scratchDir, '2026-12-28', 'lan-fake-scratch') : cwd,
        name: '历史桌面会话',
        preview: '较早的桌面会话',
        ephemeral: false,
        status: { type: 'notLoaded' },
      },
    ],
    ['ephemeral-1', { id: 'ephemeral-1', name: null, preview: '', ephemeral: true, status: { type: 'idle' } }],
  ]);
  const loaded = new Set(['desktop-1', 'ephemeral-1']);
  const approvals = new Map();
  const calls = [];
  const watched = new Set();
  const sockets = new Set();
  let approvalId = 100;
  const write = (socket, message) => {
    if (socket.destroyed) return;
    try {
      socket.write(JSON.stringify(message) + '\n');
    } catch {}
  };
  const broadcast = (message) => {
    for (const socket of sockets) write(socket, message);
  };
  function handle(socket, packet) {
    const reply = (value) => {
      if (packet.id !== undefined) write(socket, { id: packet.id, ...value });
    };
    if (packet.op === 'hello') {
      return reply({
        op: 'hello',
        pid: 4242,
        startedAt: 1,
        ready: true,
        host: true,
        tools: 61,
        version: 1,
      });
    }
    if (packet.op === 'watch') {
      watched.add(packet.threadId);
      return reply({ ok: true });
    }
    if (packet.op === 'unwatch') {
      watched.delete(packet.threadId);
      return reply({ ok: true });
    }
    if (packet.op === 'respond') {
      calls.push({ op: 'respond', requestId: packet.requestId, result: packet.result });
      const job = approvals.get(packet.requestId);
      if (job) {
        approvals.delete(packet.requestId);
        broadcast({
          event: 'serverRequest/resolved',
          message: { method: 'serverRequest/resolved', params: { threadId: job.threadId, requestId: job.id } },
        });
        broadcast({
          event: 'notification',
          message: {
            method: 'turn/completed',
            params: { threadId: job.threadId, turn: { id: job.turnId, status: job.decision === 'accept' ? 'completed' : 'interrupted' } },
          },
        });
      }
      return reply({ ok: true });
    }
    if (packet.op === 'request') {
      const { method, params = {} } = packet;
      calls.push({ method, params });
      try {
        let result;
        if (method === 'thread/loaded/list') result = { data: [...loaded], nextCursor: null };
        else if (method === 'thread/list') {
          result = {
            data: [...threads.values()]
              .filter((thread) => !thread.ephemeral)
              .map((thread) => ({
                ...thread,
                status: loaded.has(thread.id) ? thread.status : { type: 'notLoaded' },
              })),
            nextCursor: null,
          };
        } else if (method === 'thread/resume') {
          const thread = threads.get(params.threadId);
          if (!thread || thread.ephemeral) throw Object.assign(new Error('thread not found'), { code: -32603 });
          loaded.add(thread.id);
          thread.status = { type: 'idle' };
          result = { thread: { ...thread } };
        } else if (method === 'thread/read') {
          const thread = threads.get(params.threadId);
          if (!thread) throw Object.assign(new Error('thread not found'), { code: -32603 });
          result = { thread: { ...thread } };
        } else if (method === 'thread/turns/list') {
          const thread = threads.get(params.threadId);
          if (thread?.ephemeral)
            throw Object.assign(new Error('ephemeral threads do not support thread/turns/list'), { code: -32600 });
          result = {
            data: [
              {
                id: 'turn-a',
                status: 'completed',
                items: [{ id: 'item-a', type: 'agentMessage', text: 'snapshot reply' }],
              },
            ],
          };
        } else if (method === 'turn/start') {
          const thread = threads.get(params.threadId);
          if (!thread) throw Object.assign(new Error('thread not found'), { code: -32603 });
          const turnId = 'turn-new';
          if (!thread.ephemeral && !thread.preview && params.input?.[0]?.text) {
            thread.preview = params.input[0].text;
          }
          if (thread.ephemeral && thread.threadSource === 'thread_title') {
            reply({ result: { turn: { id: turnId } } });
            setTimeout(() => {
              if (!watched.has(params.threadId)) return;
              broadcast({
                event: 'notification',
                message: {
                  method: 'item/completed',
                  params: {
                    threadId: params.threadId,
                    turnId,
                    item: { id: 'title-item', type: 'agentMessage', text: '{"title":"测试新建会话标题"}' },
                  },
                },
              });
              broadcast({
                event: 'notification',
                message: {
                  method: 'turn/completed',
                  params: { threadId: params.threadId, turn: { id: turnId, status: 'completed' } },
                },
              });
            }, 15);
            return;
          }
          if (params.input?.[0]?.text?.includes('审批')) {
            const id = ++approvalId;
            approvals.set(id, { id, threadId: params.threadId, turnId });
            reply({ result: { turn: { id: turnId } } });
            setTimeout(() => {
              if (!watched.has(params.threadId)) return;
              broadcast({
                event: 'serverRequest',
                message: {
                  id,
                  method: 'item/commandExecution/requestApproval',
                  params: {
                    threadId: params.threadId,
                    turnId,
                    itemId: 'cmd-' + id,
                    command: '/usr/bin/true',
                    cwd: thread.cwd || cwd,
                    reason: 'shared fake approval',
                    kind: 'command',
                    availableDecisions: ['accept', 'decline', 'cancel'],
                  },
                },
              });
            }, 30);
            return;
          }
          result = { turn: { id: turnId } };
        } else if (method === 'thread/start') {
          const id = 'desktop-new-' + (threads.size + 1);
          const created = {
            id,
            ...(params.cwd ? { cwd: params.cwd } : {}),
            name: null,
            preview: '',
            ephemeral: !!params.ephemeral,
            threadSource: params.threadSource || null,
            status: { type: 'idle' },
          };
          threads.set(id, created);
          loaded.add(id);
          result = { thread: { ...created }, ...(created.cwd ? { cwd: created.cwd } : {}) };
        } else if (method === 'project/list') {
          result = {
            data: [
              {
                id: 'proj-1',
                name: 'my-project',
                roots: [{ path: cwd }],
              },
            ],
            nextCursor: null,
          };
        } else if (method === 'thread/unsubscribe' || method === 'turn/interrupt') {
          result = {};
        } else if (method === 'config/read') {
          result = { config: { model: 'gpt-5', mcp_servers: {} } };
        } else if (method === 'thread/name/set') {
          const thread = threads.get(params.threadId);
          if (thread) thread.name = params.name;
          result = {};
        } else throw Object.assign(new Error('unknown ' + method), { code: -32601 });
        reply({ result });
      } catch (error) {
        reply({
          error: {
            code: error.code ?? -32603,
            message: error.message || 'request failed',
          },
        });
      }
      return;
    }
    reply({ error: { code: 'UNKNOWN_OP', message: 'unknown op' } });
  }
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        let packet;
        try {
          packet = JSON.parse(line);
        } catch {
          continue;
        }
        handle(socket, packet);
      }
    });
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
  });
  return {
    threads,
    calls,
    watched,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(sockPath, resolve);
      });
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function startServer(t, { desktopDir, configFile, codex, cwd, scratchDir }) {
  const runtime = mkdtempSync(join(tmpdir(), 'lan-shared-runtime-'));
  const child = spawn(process.execPath, [plugin + 'server.mjs'], {
    env: {
      ...process.env,
      CODEX_LAN_CONFIG: configFile,
      CODEX_LAN_CODEX: codex,
      CODEX_LAN_HOST: '127.0.0.1',
      CODEX_LAN_PORT: '0',
      CODEX_LAN_CWD: cwd,
      ...(scratchDir ? { CODEX_LAN_SCRATCH_DIR: scratchDir } : {}),
      CODEX_LAN_BRIDGE_RUNTIME: runtime,
      CODEX_LAN_DESKTOP_BRIDGE_DIR: desktopDir,
      CODEX_LAN_BRIDGE_TRANSPORT: 'ipc',
      CODEX_LAN_BRIDGE_HEARTBEAT_TIMEOUT_MS: '1500',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buffer = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line);
      const job = pending.get(message.id);
      if (!job) continue;
      pending.delete(message.id);
      job(message);
    }
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  let next = 0;
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = ++next;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const call = async (name, args) => {
    const response = await rpc('tools/call', { name, arguments: args });
    return response.error ? response.error : response.result;
  };
  const bridgePid = () => {
    try {
      return JSON.parse(readFileSync(join(runtime, 'bridge.json'), 'utf8')).pid;
    } catch {
      return null;
    }
  };
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 8000);
      await exited;
      clearTimeout(timer);
    }
    try {
      await waitFor(() => !pidAlive(bridgePid()), 6000);
    } catch {}
    const pid = bridgePid();
    if (pid && pidAlive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(runtime, { recursive: true, force: true });
  });
  const initialized = await rpc('initialize', { protocolVersion: '2026-01-26', capabilities: {} });
  assert.equal(initialized.result.protocolVersion, '2026-01-26');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  return { child, rpc, call, bridgePid, stderr: () => stderr };
}

async function pair(origin, secret) {
  const response = await fetch(origin + '/api/pair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket: secret }),
  });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie');
  return cookie.split(';')[0];
}

test('the bridge joins the desktop App Server and exposes its sessions to the phone', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lan-shared-'));
  const desktopDir = join(dir, 'desktop-bridge');
  const scratchDir = join(dir, 'scratch-codex');
  const configFile = join(dir, 'missing.json');
  const fakeCodex = join(dir, 'fake-codex');
  writeFileSync(fakeCodex, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const observer = createFakeObserver(desktopDir, dir, scratchDir);
  await observer.listen();
  const server = await startServer(t, { desktopDir, configFile, codex: fakeCodex, cwd: dir, scratchDir });
  t.after(async () => {
    await observer.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });

  const started = (await server.call('lan_gateway_start', {})).structuredContent;
  assert.equal(started.running, true);
  assert.equal(started.appMode, 'desktop');
  assert.equal(started.sharedPid, 4242);
  assert.equal(started.sharedTools, 61);
  assert.deepEqual(started.threads, [], 'the desktop panel only lists phone-created tasks');
  assert.equal(observer.watched.has('desktop-1'), true);
  assert.equal(observer.watched.has('desktop-2'), false);
  assert.equal(observer.watched.has('ephemeral-1'), false);

  const secret = randomBytes(32).toString('base64url');
  const ticket = (
    await server.call('lan_pairing_create', {
      digest: digestOf(secret),
      codeDigest: digestOf('123456'),
    })
  ).structuredContent;
  const cookie = await pair(started.origin, secret);
  const api = async (path, body) => {
    const response = await fetch(started.origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Cookie: cookie,
        Origin: started.origin,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  const threads = await api('/api/threads');
  assert.equal(threads.status, 200);
  const threadListCall = observer.calls.find((call) => call.method === 'thread/list');
  assert.deepEqual(threadListCall?.params?.modelProviders, [], 'thread/list must include all model providers');
  assert.deepEqual(threadListCall?.params?.sourceKinds, ['cli', 'vscode', 'exec', 'appServer', 'unknown']);
  assert.deepEqual(
    threads.body.data.map((thread) => thread.id),
    ['desktop-1', 'desktop-2'],
  );
  assert.equal(threads.body.data[0].readOnly, undefined);
  assert.equal(threads.body.data[0].name, '桌面会话');
  assert.equal(threads.body.data[1].name, '历史桌面会话');

  // A historical desktop session that was not loaded yet is resumed and
  // watched lazily when the phone opens it.
  const history = await api('/api/threads/desktop-2');
  assert.equal(history.status, 200);
  assert.equal(history.body.thread.name, '历史桌面会话');
  assert.equal(history.body.turns[0].items[0].text, 'snapshot reply');
  assert.ok(observer.calls.some((call) => call.method === 'thread/resume' && call.params.threadId === 'desktop-2'));
  assert.equal(observer.watched.has('desktop-2'), true);

  const snapshot = await api('/api/threads/desktop-1');
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.thread.name, '桌面会话');
  assert.equal(snapshot.body.turns[0].items[0].text, 'snapshot reply');

  // Default control permission: the phone can send a message to a desktop
  // session without any read-only choice.
  const sent = await api('/api/threads/desktop-1/messages', { text: '来自手机的消息' });
  assert.equal(sent.status, 202);
  assert.equal(sent.body.turnId, 'turn-new');
  const turnStart = observer.calls.find((call) => call.method === 'turn/start');
  assert.equal(turnStart.params.threadId, 'desktop-1');
  assert.equal(turnStart.params.input[0].text, '来自手机的消息');

  // Approvals from the desktop session reach the phone and can be answered.
  assert.equal((await api('/api/threads/desktop-1/messages', { text: '请审批' })).status, 202);
  const card = await waitFor(async () => {
    const { body } = await api('/api/threads/desktop-1/approvals');
    return body.data[0];
  }, 4000);
  assert.equal(card.command, '/usr/bin/true');
  assert.equal(card.reason, 'shared fake approval');
  assert.equal((await api('/api/approvals/' + card.requestId, { decision: 'decline' })).status, 202);
  const answered = observer.calls.find((call) => call.op === 'respond');
  assert.deepEqual(answered.result, { decision: 'decline' });
  await waitFor(async () => (await api('/api/threads/desktop-1/approvals')).body.data.length === 0, 4000);

  // Unscoped phone can query workspaces and start a brand-new persistent session on the desktop App Server.
  const wsRes = await api('/api/workspaces');
  assert.equal(wsRes.status, 200);
  assert.equal(wsRes.body.canCreate, true);
  assert.equal(wsRes.body.defaultCwd, dir);
  assert.equal(wsRes.body.projectsAuthoritative, true);
  assert.equal(wsRes.body.scratchRoot, scratchDir);
  assert.deepEqual(wsRes.body.workspaces, [{ path: dir, name: 'my-project', projectId: 'proj-1' }]);
  const createdRes = await api('/api/threads', { cwd: dir });
  assert.equal(createdRes.status, 201);
  const createdId = createdRes.body.thread.id;
  assert.match(createdId, /^desktop-new-/);
  assert.equal(observer.watched.has(createdId), true, 'newly created thread must be watched on desktop observer');
  const startCall = observer.calls.find((call) => call.method === 'thread/start');
  assert.equal(startCall?.params?.cwd, dir);
  assert.equal(startCall?.params?.ephemeral, false);

  // Explicitly passing cwd: null creates a Desktop-parity scratch directory under scratchDir/YYYY-MM-DD/<slug>, never '/'.
  const callsBeforeNoWs = observer.calls.length;
  const noWsRes = await api('/api/threads', { cwd: null, prompt: 'WiFi setup test' });
  assert.equal(noWsRes.status, 201);
  assert.ok(noWsRes.body.thread.cwd.startsWith(scratchDir + '/'), 'scratch cwd must live under scratchDir');
  assert.match(noWsRes.body.thread.cwd, /\/\d{4}-\d{2}-\d{2}\/wifi-setup-test$/);
  const noWsStartCall = observer.calls
    .slice(callsBeforeNoWs)
    .find((call) => call.method === 'thread/start' && call.params?.ephemeral === false);
  assert.ok(noWsStartCall, 'projectless create must call thread/start');
  assert.equal(noWsStartCall.params.cwd, noWsRes.body.thread.cwd);
  const noWsRes2 = await api('/api/threads', { cwd: null, prompt: 'WiFi setup test' });
  assert.equal(noWsRes2.status, 201);
  assert.match(noWsRes2.body.thread.cwd, /\/\d{4}-\d{2}-\d{2}\/wifi-setup-test-2$/);
  const afterCreateList = await api('/api/threads');
  assert.ok(afterCreateList.body.data.some((thread) => thread.id === createdId));
  assert.equal((await api('/api/threads/' + createdId + '/messages', { text: '新建会话首条消息' })).status, 202);
  const titledThread = await waitFor(async () => {
    const { body } = await api('/api/threads');
    const found = body.data.find((thread) => thread.id === createdId);
    return found?.name === '测试新建会话标题' ? found : null;
  }, 4000);
  assert.equal(titledThread.name, '测试新建会话标题');
  assert.equal(titledThread.preview, '新建会话首条消息');

  // Scoped pairing for one desktop session works; threads that are not
  // attached (ephemeral drafts) cannot be registered.
  assert.equal(
    (
      await server.call('lan_pairing_create', {
        digest: digestOf('not-a-thread'),
        codeDigest: digestOf('654321'),
        threadId: 'ephemeral-1',
      })
    ).structuredContent.error,
    'THREAD_NOT_FOUND',
  );
  const scopedSecret = randomBytes(32).toString('base64url');
  assert.equal(
    (
      await server.call('lan_pairing_create', {
        digest: digestOf(scopedSecret),
        codeDigest: digestOf('654321'),
        threadId: 'desktop-1',
      })
    ).structuredContent.error,
    undefined,
  );
  const scopedCookie = await pair(started.origin, scopedSecret);
  const scopedThreads = await fetch(started.origin + '/api/threads', { headers: { Cookie: scopedCookie } });
  assert.equal(scopedThreads.status, 200);
  assert.deepEqual(
    (await scopedThreads.json()).data.map((thread) => thread.id),
    ['desktop-1'],
  );

  // When the desktop App Server disappears, the gateway stops and reports it.
  await observer.close();
  await waitFor(async () => {
    const status = (await server.call('lan_status', {})).structuredContent;
    return status.running === false && status.problem === 'APP_SERVER_DISCONNECTED';
  }, 5000);
  await waitFor(async () => {
    const status = (await server.call('lan_status', {})).structuredContent;
    return status.appServer === false;
  }, 3000);
  assert.equal(server.stderr(), '');
});
