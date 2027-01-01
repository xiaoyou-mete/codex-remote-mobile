import { parseArgs } from 'node:util';
import qr from 'qrcode-terminal';
import { isAbsolute } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { AppServerClient } from './app-server-client.mjs';
import { CodexBridge } from './bridge.mjs';
import { MobileGateway } from './gateway.mjs';
import { demo } from './demo.mjs';

const { values: v } = parseArgs({
  options: {
    demo: { type: 'boolean' },
    socket: { type: 'string' },
    thread: { type: 'string', multiple: true },
    host: { type: 'string', default: '127.0.0.1' },
    port: { type: 'string', default: '8787' },
    cert: { type: 'string' },
    key: { type: 'string' },
    help: { type: 'boolean' },
  },
});
const usage =
  'npm run demo   |   npm start -- --socket /absolute/path/app.sock --thread UUID [--host IP --port 8787 --cert FILE --key FILE]';
let fixture,
  client,
  gateway,
  stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  process.stdin.pause();
  await gateway?.close();
  await client?.close();
  await fixture?.close();
}
try {
  if (v.help) {
    console.log(usage);
  } else {
    if (!/^\d+$/.test(v.port) || Number(v.port) > 65535 || !!v.key !== !!v.cert) throw Error(usage);
    let endpoint, threadIds;
    if (v.demo) {
      if (v.socket || v.thread) throw Error(usage);
      fixture = await demo();
      endpoint = fixture.endpoint;
      threadIds = [fixture.threadId];
    } else {
      if (
        !v.socket ||
        !isAbsolute(v.socket) ||
        /[:%?#\s]/.test(v.socket) ||
        !v.thread?.length ||
        v.thread.some((id) => !/^[\w-]{1,128}$/.test(id))
      )
        throw Error(usage);
      const s = statSync(v.socket);
      if (!s.isSocket() || s.uid !== process.getuid())
        throw Error('Expected a Unix socket owned by the current user');
      endpoint = 'ws+unix://localhost' + v.socket + ':/rpc';
      threadIds = v.thread;
    }
    client = new AppServerClient({ endpoint });
    const bridge = new CodexBridge(client, { threadIds });
    await client.connect();
    for (const id of threadIds) await bridge.attachThread(id);
    gateway = new MobileGateway(bridge, {
      host: v.host,
      port: Number(v.port),
      token: process.env.CODEX_BRIDGE_TOKEN,
      tls: v.cert ? { cert: readFileSync(v.cert), key: readFileSync(v.key) } : undefined,
    });
    await gateway.listen();
    const link = () => {
      const url = gateway.pairingLink();
      if (v.host !== '127.0.0.1' && process.stdout.isTTY) qr.generate(url, { small: true });
      console.log('配对链接（仅限一台设备，两分钟内有效）\n' + url);
    };
    console.log(v.demo ? '隔离演示 · 本机模拟模型' : '已连接指定的 Codex 会话');
    link();
    if (process.stdin.isTTY) {
      console.log('按回车重新生成配对链接，按 Ctrl+C 退出。');
      process.stdin.on('data', link);
    }
    process.once('SIGINT', () => stop());
    process.once('SIGTERM', () => stop());
    client.once('disconnected', () => {
      if (!stopping) {
        console.error('App Server 已断开，重新启动网关以绑定会话。');
        void stop(1);
      }
    });
  }
} catch (e) {
  console.error('启动失败', e.code ?? e.message);
  await stop(1);
}
