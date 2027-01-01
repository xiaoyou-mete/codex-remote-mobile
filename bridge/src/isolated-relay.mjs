import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { approvalMethods } from './app-server-client.mjs';

const allowed = new Set([
  'thread/read',
  'thread/turns/list',
  'turn/start',
  'turn/steer',
  'turn/interrupt',
]);
const visible = new Set([
  'thread/closed',
  'serverRequest/resolved',
  'thread/status/changed',
  'turn/started',
  'turn/completed',
  'item/agentMessage/delta',
  'item/commandExecution/outputDelta',
  'item/started',
  'item/completed',
]);

// The transport owns both native endpoints. The relay can be discarded at any
// time. Do not wait for its IPC writes inside the desktop forwarding path.
export async function startRelay(client, threadId) {
  if (!client.initialized || !client.hostSubscription) throw Error('HOST_NOT_READY');
  const worker = fork(new URL('./relay-worker.mjs', import.meta.url), [], {
    env: {},
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const prefix = 'relay-' + randomUUID() + '-';
  const decisions = new Map();
  let stopped = false,
    queued = 0,
    bytes = 0;
  const exit = once(worker, 'exit');
  exit.catch(() => {});
  function stop() {
    if (stopped) return;
    stopped = true;
    client.off('notification', notification);
    client.off('serverRequest', approval);
    client.off('hostAnswer', answer);
    client.off('disconnected', stop);
    decisions.clear();
    if (worker.pid && worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
  }
  const send = (packet) => {
    if (stopped || !worker.connected) return;
    try {
      const size = Buffer.byteLength(JSON.stringify(packet));
      if (size + bytes > 4 * 1024 * 1024 || queued >= 128) return stop();
      bytes += size;
      queued++;
      worker.send(packet, (error) => {
        bytes -= size;
        queued--;
        if (error) stop();
      });
    } catch {
      stop();
    }
  };
  function notification(m) {
    const p = m.params;
    if (p?.threadId !== threadId || !visible.has(m.method)) return;
    if (m.method === 'serverRequest/resolved') decisions.delete(p.requestId);
    if (m.method === 'thread/closed') return stop();
    send({ type: 'server', message: m });
  }
  function approval(m) {
    if (m.params?.threadId !== threadId || !approvalMethods.has(m.method)) return;
    decisions.set(m.id, m.params.availableDecisions ?? ['accept', 'decline']);
    send({ type: 'server', message: m });
  }
  function answer({ id, threadId: source }) {
    if (source !== threadId) return;
    decisions.delete(id);
    send({ type: 'desktop', message: { id, result: {} } });
  }
  client.on('notification', notification);
  client.on('serverRequest', approval);
  client.on('hostAnswer', answer);
  client.once('disconnected', stop);
  worker.once('exit', stop);
  worker.once('error', stop);
  worker.once('disconnect', stop);

  let inflight = 0;
  async function forward({ method, id, params, result }) {
    if (stopped) return;
    if (method == null) {
      const options = decisions.get(id);
      const decision = result?.decision;
      if (!options?.includes(decision) || !['accept', 'decline', 'cancel'].includes(decision))
        return stop();
      decisions.delete(id);
      client.respond(id, { decision });
      return;
    }
    if (typeof id !== 'string' || !id.startsWith(prefix) || inflight >= 12) return stop();
    if (method !== 'thread/loaded/list' && (!allowed.has(method) || params?.threadId !== threadId))
      return stop();
    inflight++;
    try {
      // Filter the owner process's inventory before returning it to the relay.
      const result = await client.request(method, params);
      if (method === 'thread/loaded/list') result.data = result.data.filter((v) => v === threadId);
      send({ type: 'server', message: { id, result } });
    } catch {
      send({ type: 'server', message: { id, error: { code: -32000 } } });
    } finally {
      inflight--;
    }
  }
  try {
    const link = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('RELAY_TIMEOUT')), 12000);
      timer.unref();
      worker.once('exit', () => {
        clearTimeout(timer);
        reject(Error('RELAY_EXIT'));
      });
      worker.once('error', reject);
      worker.on('message', (packet) => {
        if (packet.type === 'ready') {
          clearTimeout(timer);
          resolve(packet.link);
        }
        if (packet.type === 'rpc') forward(packet.message).catch(stop);
      });
      send({ type: 'start', prefix, threadId });
    });
    return { worker, link, exit, stop };
  } catch (error) {
    stop();
    throw error;
  }
}
