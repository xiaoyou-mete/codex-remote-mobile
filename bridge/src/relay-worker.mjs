import { EventEmitter } from 'node:events';
import { StdioClient } from './stdio-client.mjs';
import { CodexBridge } from './bridge.mjs';
import { MobileGateway } from './gateway.mjs';

// Private parent/child IPC only. Never inherit the desktop or CLI pipe ends.
if (!process.send) throw Error('Expected a parent process');
const channel = new EventEmitter();
channel.input = {
  get writable() {
    return process.connected;
  },
  write(line) {
    return process.send({ type: 'rpc', message: JSON.parse(line) });
  },
};
let gateway,
  started = false;
process.on('disconnect', () => process.exit(0));
process.on('message', async (packet) => {
  try {
    if (packet.type === 'start' && !started) {
      started = true;
      channel.prefix = packet.prefix;
      const client = new StdioClient({ sideChannel: channel });
      const bridge = new CodexBridge(client, { threadIds: [packet.threadId] });
      await bridge.attachThread(packet.threadId);
      gateway = new MobileGateway(bridge, { host: '127.0.0.1', port: 0 });
      await gateway.listen();
      process.send({ type: 'ready', link: gateway.pairingLink() });
    } else if (packet.type === 'server' || packet.type === 'desktop') {
      channel.emit(packet.type, packet.message);
    }
  } catch {
    process.exit(1);
  }
});
