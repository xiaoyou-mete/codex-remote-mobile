// Local Responses fixture. Codex itself runs the turn and owns the approval.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { AppServerClient } from './app-server-client.mjs';

export async function demo({ modelOnly = false } = {}) {
  const dir = mkdtempSync(modelOnly ? '/private/tmp/codex-lan-probe-' : '/tmp/codex-bridge-');
  const endpoint = 'ws+unix://localhost' + dir + '/api.sock:/rpc';
  const owner = new AppServerClient({ endpoint });
  let child,
    serial = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== 'POST' || req.url.split('?')[0] !== '/v1/responses') {
      if (modelOnly) console.log('Other fixture request', req.method);
      return res.writeHead(404).end();
    }
    const n = ++serial,
      id = 'r_' + n;
    const text =
      n === 2
        ? '已收到消息。手机和 Codex 的连接正常，可以继续追问。'
        : '已收到消息。这条回复来自本机模拟模型。';
    const item =
      n === 1
        ? {
            type: 'function_call',
            id: 'fc_1',
            call_id: 'call_1',
            name: 'exec_command',
            arguments: JSON.stringify({
              cmd: '/usr/bin/true',
              sandbox_permissions: 'require_escalated',
              justification: '验证手机审批通道。此测试命令不修改文件，可以取消本轮。',
            }),
          }
        : {
            type: 'message',
            id: 'msg_' + n,
            role: 'assistant',
            content: [{ type: 'output_text', text, annotations: [] }],
          };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type, data) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
    send('response.created', { response: { id, status: 'in_progress' } });
    send('response.output_item.added', {
      output_index: 0,
      item: n === 1 ? item : { ...item, content: [] },
    });
    const finish = () => {
      send('response.output_item.done', { output_index: 0, item });
      send('response.completed', { response: { id, status: 'completed', output: [item] } });
      res.end();
    };
    if (n === 1) return finish();
    let i = 0;
    const step = setInterval(() => {
      if (i >= text.length) {
        clearInterval(step);
        finish();
        return;
      }
      send('response.output_text.delta', {
        item_id: item.id,
        content_index: 0,
        output_index: 0,
        delta: text.slice(i, i + 3),
      });
      i += 3;
    }, 85);
    res.once('close', () => clearInterval(step));
  });
  async function close() {
    await owner.close();
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 2500);
      await exited;
      clearTimeout(timer);
    }
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mkdirSync(dir + '/tmp', { mode: 0o700 });
    writeFileSync(
      dir + '/config.toml',
      `
model = "gpt-5.4"
model_provider = "fixture"
approval_policy = "on-request"
approvals_reviewer = "user"
sandbox_mode = "read-only"
cli_auth_credentials_store = "file"
check_for_update_on_startup = false
[analytics]
enabled = false
[model_providers.fixture]
name = "Bridge Test"
base_url = "http://127.0.0.1:` +
        server.address().port +
        `/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`,
      { mode: 0o600 },
    );
    if (modelOnly) return { dir, close, modelCalls: () => serial };
    child = spawn('codex', ['app-server', '--listen', 'unix://' + dir + '/api.sock'], {
      cwd: dir,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        CODEX_HOME: dir,
        TMPDIR: dir + '/tmp',
        NO_PROXY: '127.0.0.1',
      },
    });
    await once(child, 'spawn');
    for (let i = 0; ; i++) {
      try {
        await owner.connect();
        break;
      } catch (e) {
        if (i > 75 || child.exitCode !== null || !['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw e;
        await delay(100);
      }
    }
    const started = await owner.request('thread/start', {
      cwd: dir,
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      modelProvider: 'fixture',
    });
    if (started.modelProvider !== 'fixture' || started.approvalsReviewer !== 'user')
      throw Error('Unexpected demo configuration');
    const threadId = started.thread.id;
    const approval = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('No pending demo approval')), 15000);
      owner.once('serverRequest', (m) => {
        clearTimeout(timer);
        resolve(m);
      });
    });
    const [, pending] = await Promise.all([
      owner.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: '测试一次命令审批，并告诉我执行结果。', text_elements: [] }],
      }),
      approval,
    ]);
    if (
      pending.method !== 'item/commandExecution/requestApproval' ||
      pending.params.threadId !== threadId
    )
      throw Error('Unexpected demo request');
    return {
      owner,
      dir,
      endpoint,
      threadId,
      pending,
      close,
      repeat() {
        serial = 0;
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
