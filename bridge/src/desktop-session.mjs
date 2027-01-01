import { AppServerClient } from './app-server-client.mjs';
import { CodexBridge } from './bridge.mjs';
import { DesktopReader, DesktopSnapshots } from './desktop-reader.mjs';
import { MobileGateway } from './gateway.mjs';
import { statSync } from 'node:fs';

export const threadPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// One grant belongs to one launch of the selected app. Never transfer a
// browser session, an upstream request or a grant to a replacement process.
export class DesktopSession {
  constructor({
    gatewayOptions = {},
    socket,
    queue = false,
    report = () => {},
    createReader,
  } = {}) {
    if (socket && queue) throw Error('Choose socket or queue');
    this.queue = queue;
    this.options = gatewayOptions;
    this.socket = socket;
    this.report = report;
    this.createReader = createReader ?? (() => new DesktopReader({ queue: this.queue }));
    this.generation = 0;
    this.ending = Promise.resolve();
  }
  observe(pids) {
    if (this.pid && !pids.includes(this.pid)) {
      this.pid = null;
      this.revoke();
    }
    this.pid ??= pids[0];
  }
  scheduleRecovery() {
    if (!this.pid || this.socket || this.queue || this.retry) return;
    const generation = this.generation;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (generation === this.generation) void this.prepare();
    }, 1500);
    this.retry.unref();
  }
  onLoss(client) {
    client.once('disconnected', () => {
      if (client !== this.client) return;
      this.revoke();
      // Reconnect the reader once. Never restore a grant, cookie or queued message.
      this.scheduleRecovery();
    });
  }
  socketClient() {
    if (!this.socket.startsWith('/') || /[:%?#\s]/.test(this.socket)) throw Error('INVALID_SOCKET');
    const s = statSync(this.socket);
    if (!s.isSocket() || s.uid !== process.getuid()) throw Error('INVALID_SOCKET');
    return new AppServerClient({ endpoint: 'ws+unix://localhost' + this.socket + ':/rpc' });
  }
  // Only initialize the transport. No thread, gateway or ticket before sharing.
  async prepare() {
    if (!this.pid || this.queue || this.client) return;
    const generation = this.generation;
    await this.ending;
    if (generation !== this.generation || !this.pid || this.client) return;
    try {
      const reader = (this.client = this.socket ? this.socketClient() : this.createReader());
      this.onLoss(reader);
      await reader.connect();
      if (generation === this.generation) {
        this.prepared = reader;
        this.report({ state: 'standby' });
      }
    } catch {
      if (generation === this.generation) await this.revoke();
    }
  }
  revoke() {
    clearTimeout(this.retry);
    this.retry = null;
    ++this.generation;
    const { gateway, client } = this;
    this.gateway = this.client = this.prepared = null;
    this.report({ state: 'stopped' });
    const previous = this.ending;
    this.ending = Promise.allSettled([previous, gateway?.close(), client?.close()]);
    return this.ending;
  }
  pair() {
    if (this.gateway && this.pid)
      this.report({
        state: 'ready',
        link: this.gateway.pairingLink(),
        readOnly: !this.socket && !this.queue,
      });
  }
  async share(threadId) {
    if (!this.pid || !threadPattern.test(threadId)) throw Error('INVALID_SELECTION');
    const prepared =
      !this.gateway && !this.queue && this.client?.initialized && this.prepared === this.client
        ? this.client
        : null;
    if (prepared) this.client = null;
    this.prepared = null;
    const pending = this.revoke(),
      gen = this.generation;
    await pending;
    if (gen !== this.generation) return prepared?.close();
    try {
      let client, bridge;
      if (this.socket) {
        client = prepared || this.socketClient();
        bridge = new CodexBridge(client, { threadIds: [threadId] });
      } else {
        client = prepared || this.createReader();
        bridge = new DesktopSnapshots(client, threadId);
      }
      this.client = client;
      if (!prepared) this.onLoss(client);
      if (!prepared) await client.connect();
      else if (!prepared.initialized) throw Error('READER_EXITED');
      if (gen !== this.generation) return;
      await bridge.attachThread(threadId);
      if (gen !== this.generation) return;
      const gateway = new MobileGateway(bridge, this.options);
      await gateway.listen();
      if (gen !== this.generation) {
        await gateway.close();
        return;
      }
      this.gateway = gateway;
      this.pair();
    } catch (error) {
      if (gen !== this.generation) return;
      await this.revoke();
      throw error;
    }
  }
}
