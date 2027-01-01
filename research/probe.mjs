// Protocol experiment, Node 26. Only the Unix/desktop labs need the ws package.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

const interactive=process.argv.includes('--interactive-lab');
const desktopLab = interactive || process.argv.includes('--desktop-lab');
const unixLab = desktopLab || process.argv.includes('--unix-lab');
if (desktopLab && process.platform !== 'darwin') throw Error('Desktop test requires macOS');
const root = mkdtempSync(join(unixLab ? '/private/tmp' : tmpdir(), 'codex-lan-probe-'));
let desktop;
let observer;
const observations = [];
let fixtureCompletion = 0;
const env = { HOME: root, CODEX_HOME: root, PATH: process.env.PATH, TMPDIR: root };
if(unixLab) {
  env.TMPDIR=join(root,'scratch');
  mkdirSync(env.TMPDIR,{mode:0o700});
}
env.NO_PROXY = env.no_proxy = 'localhost,127.0.0.1';
const clients = [];
const children = [];
const loopback = '127.0.0.1';
const approval = 'item/commandExecution/requestApproval';
const token = randomBytes(32).toString('hex');
let modelCalls = 0;
let preparing=false;
const mcpLab = process.argv.includes('--mcp-lab');
const apiQueue = process.argv.includes('--api-queue');
const hookLab = mcpLab || process.argv.includes('--hook-lab');
const notices = [];
let denialReachedModel = false;
const fixtureKey = randomBytes(32).toString('hex');
const fixtureReason = 'Local fixture only. This request should be declined.';
function assertTestCommand(req) {
  assert(req.method===approval && req.params.reason===fixtureReason &&
    req.params.command?.includes('/usr/bin/true'),
    'Unexpected command or reason, no decision sent');
}

// Minimal stateless MCP/HTTP peer for this disposable test only. No transcript access.
async function fixtureMcp(req,res) {
  if (req.method !== 'POST') return res.writeHead(405).end();
  let body = '';
  req.setEncoding('utf8');
  for await (const part of req) body += part;
  const {id,method,params} = JSON.parse(body);
  if (id == null) return res.writeHead(202).end();
  const reply = data => res.writeHead(200,{'Content-Type':'application/json'})
    .end(JSON.stringify({jsonrpc:'2.0',id,...data}));
  if (method==='initialize') return reply({result:{
    protocolVersion:params.protocolVersion,capabilities:{tools:{}},
    serverInfo:{name:'fixture_events',version:'1.0.0'}
  }});
  if (method==='tools/list') return reply({result:{tools:[{
    name:'report_event',description:'Local lifecycle experiment',
    inputSchema:{type:'object',properties:{
      name:{type:'string'},session:{type:'string'},turn:{type:'string'},tool:{type:'string'},
      command:{type:'string'},reason:{type:['string','null']},cwd:{type:'string'}
    },required:['name','session','turn']}
  }]}});
  if (method!=='tools/call'||params.name!=='report_event')
    return reply({error:{code:-32601,message:'Unsupported'}});
  const notice=params.arguments;
  notices.push(notice);
  let outcome = {};
  if (notice.name==='PermissionRequest') {
    if (modelCalls===1) {
      outcome={hookSpecificOutput:{hookEventName:'PermissionRequest',
        decision:{behavior:'deny',message:'Declined by local test client.'}}};
    } else {
      // Simulate the gateway's own device-response deadline. Return no decision.
      await delay(700);
    }
  }
  return reply({result:{content:[{type:'text',text:JSON.stringify(outcome)}]}});
}

// Return a harmless approval prompt, then a fixed assistant message.
const fixture = http.createServer((req, res) => {
  if (mcpLab && req.url==='/fixture-mcp/'+fixtureKey) {
    fixtureMcp(req,res).catch(()=>res.writeHead(400).end());
    return;
  }
  if (process.env.PROBE_DEBUG) console.error('HTTP', req.method, req.url.split('/')[1]);
  if (hookLab && req.method === 'POST' && req.url === '/fixture-event'
      && req.headers.authorization === 'Bearer ' + fixtureKey) {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', part => { raw += part; });
    req.on('end', () => {
      const notice = JSON.parse(raw);
      notices.push(notice);
      // First run: the simulated user declines. Second: no device response.
      if (notice.name === 'PermissionRequest' && modelCalls === 3) return;
      res.end(notice.name === 'PermissionRequest' ? 'deny' : '');
    });
    return;
  }
  req.resume();
  if (req.method !== 'POST' || !req.url.endsWith('/responses')) {
    res.writeHead(404).end();
    return;
  }
  const id = 'r_' + ++modelCalls;
  if (hookLab && modelCalls === 2) {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      denialReachedModel = JSON.parse(body).input.some(item =>
        item.type === 'function_call_output' && item.call_id === 'call_1' &&
        JSON.stringify(item.output).includes('Declined by local test client.'));
    });
  }
  // Keep the last turn active until client B explicitly interrupts it.
  if (!hookLab && modelCalls >= 4) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': waiting for interrupt\n\n');
    return;
  }
  const first = !preparing && (modelCalls === 1 || (hookLab && modelCalls === 3));
  const text = preparing ? '这是本机隔离测试。请在下方输入并发送「局域网审批测试」，出现审批后不要点击。'
    : interactive ? '局域网审批测试已结束。' : 'Fixture finished';
  const item = first
    ? { type: 'function_call', id: 'fc_' + modelCalls, call_id: 'call_' + modelCalls, name: 'exec_command',
        arguments: JSON.stringify({ cmd: '/usr/bin/true', sandbox_permissions: 'require_escalated',
          justification: fixtureReason }) }
    : { type: 'message', id: 'msg_' + modelCalls, role: 'assistant',
        content: [{ type: 'output_text', text, annotations: [] }] };
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (type, data) => res.write('event: ' + type + '\ndata: ' +
    JSON.stringify({ type, ...data }) + '\n\n');
  send('response.created', { response: { id, status: 'in_progress' } });
  send('response.output_item.added', { output_index: 0, item: first ? item : { ...item, content: [] } });
  if (!first) send('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: text });
  const complete=()=>{
    fixtureCompletion=performance.now();
    send('response.output_item.done', { output_index: 0, item });
    send('response.completed', { response: { id, status: 'completed', output: [item] } });
    res.end();
  };
  if (unixLab && !first) setTimeout(complete,600);
  else complete();
});

async function listen(server) {
  server.listen(0, loopback);
  await once(server, 'listening');
  return server.address().port;
}

async function waitFor(check, description, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = check();
    if (result) return result;
    await delay(20);
  }
  throw new Error('Timeout: ' + description);
}

async function startServer() {
  if (unixLab) {
    const path = join(root,'server-'+children.length+'.sock');
    const child = spawn('codex', ['app-server', '--listen', 'unix://'+path],
      {cwd:root,env,stdio:['ignore','ignore','ignore']});
    children.push(child);
    return {child,url:'ws+unix://localhost'+path+':/rpc'};
  }
  const reservation = http.createServer();
  const port = await listen(reservation);
  await new Promise(resolve => reservation.close(resolve));
  const url = 'ws://' + loopback + ':' + port;
  const child = spawn('codex', ['app-server', '--listen', url, '--ws-auth', 'capability-token',
    '--ws-token-file', join(root, 'token')], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  children.push(child);
  child.stderr.on('data', chunk => {
    if (process.env.PROBE_DEBUG) process.stderr.write(chunk);
  });
  return { child, url };
}

async function connect({ child, url }, name) {
  const history = [];
  const Client = unixLab ? (await import('ws')).default : WebSocket;
  let serial = 0;
  const deadline = Date.now() + 8000;
  let socket;
  while (true) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error('Cannot start ' + name);
    socket = new Client(url, unixLab ? {handshakeTimeout:2000} : { headers: { Authorization: 'Bearer ' + token } });
    const ok = await new Promise(resolve => {
      socket.onopen = () => resolve(true);
      socket.onerror = () => resolve(false);
    });
    if (ok) break;
    await delay(100);
  }
  clients.push(socket);
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    history.push(m);
    if (process.env.PROBE_DEBUG) console.error(name, m.method ?? m.id,
      m.error ?? m.params?.error ?? m.params?.message ?? m.params?.turn?.error ?? '');
  };
  const send = data => socket.send(JSON.stringify(data));
  async function rpc(method, params = {}) {
    const id = ++serial;
    send({ id, method, params });
    const r = await waitFor(() => history.find(m => !m.method && m.id === id), name + ' ' + method);
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code });
    return r.result;
  }
  const event = method => waitFor(() => {
    const found = history.find(m => m.method === method);
    if (!found && history.some(m => m.method === 'turn/completed')) throw new Error(name + ' turn ended without ' + method);
    return found;
  }, name + ' ' + method);
  await rpc('initialize', { clientInfo: { name: 'lan_probe_' + name, version: '0.1.0' },
    capabilities: { experimentalApi: name==='c' && apiQueue, requestAttestation: false } });
  send({ method: 'initialized' });
  return { rpc, event, send, history };
}

// A separate, synthetic user profile. Never register hooks on a real account.
async function probeHooks(port) {
  const script = join(root, 'fixture-hook.mjs');
  const hookFile = join(root, 'hooks.json');
  const events = ['PreToolUse', 'PermissionRequest', 'Stop'];
  // This test hook can only deny or leave the decision to the normal reviewer.
  if (!mcpLab) writeFileSync(script, `
import {readFileSync} from 'node:fs';
const input = JSON.parse(readFileSync(0, 'utf8'));
const name = input.hook_event_name;
try {
  const response = await fetch('http://127.0.0.1:${port}/fixture-event', {
    method: 'POST', signal: AbortSignal.timeout(700), redirect: 'error',
    headers: {authorization: 'Bearer ${fixtureKey}'},
    body: JSON.stringify({name,session:input.session_id,turn:input.turn_id,tool:input.tool_name})
  });
  if (response.ok && name === 'PermissionRequest' && await response.text() === 'deny') {
    console.log(JSON.stringify({hookSpecificOutput:{hookEventName:name,
      decision:{behavior:'deny',message:'Declined by local test client.'}}}));
  }
} catch { /* No decision. The real app-server should ask its normal reviewer. */ }
`, {mode:0o600});
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  const command = quote(process.execPath) + ' ' + quote(script);
  const handler = name => mcpLab ? {
    type:'mcp_tool',server:'fixture_events',tool:'report_event',timeout:4,
    input:{name:'${hook_event_name}',session:'${session_id}',turn:'${turn_id}',
      ...(name==='Stop'?{}:{tool:'${tool_name}'}),
      ...(name==='PermissionRequest'?{
        command:'${tool_input.command}',reason:'${tool_input.description}',cwd:'${cwd}'
      }:{})}
  } : {type:'command',command,timeout:4};
  if (mcpLab) appendFileSync(join(root,'config.toml'),
    '\n[mcp_servers.fixture_events]\nurl = "http://127.0.0.1:'+port+'/fixture-mcp/'+fixtureKey+'"\nrequired = true\n');
  const hooks = Object.fromEntries(events.map(name=>[name,[{hooks:[handler(name)]}]]));
  const matchesFixture = h => mcpLab
    ? h.handlerType==='mcpTool' && h.server==='fixture_events' && h.tool==='report_event'
    : h.handlerType==='command' && h.command===command;
  writeFileSync(hookFile, JSON.stringify({hooks}), {mode:0o600});
  const list = async client => (await client.rpc('hooks/list', {cwds:[root]})).data[0].hooks;
  const setup = await connect(await startServer(), 'fixture_setup');
  const entries = await list(setup);
  assert.equal(entries.length,events.length,'Unexpected hooks in temporary profile');
  for (const h of entries) {
    assert(matchesFixture(h));
    assert.equal(h.source,'user');
    assert.equal(realpathSync(h.sourcePath),realpathSync(hookFile));
    assert.equal(h.trustStatus,'untrusted');
    assert(events.some(name=>name.toLowerCase()===h.eventName.toLowerCase()));
    // Trust only our fixed, deny-only fixture, scoped to this disposable directory.
    appendFileSync(join(root,'config.toml'), '\n[hooks.state.' + JSON.stringify(h.key) +
      ']\ntrusted_hash = ' + JSON.stringify(h.currentHash) + '\n');
  }
  const a = await connect(await startServer(), 'fixture_owner');
  const trusted = await list(a);
  assert.equal(trusted.length, events.length);
  assert(trusted.every(h=>h.trustStatus==='trusted' && matchesFixture(h)));
  const started = await a.rpc('thread/start',{cwd:root,sandbox:'read-only',
    approvalPolicy:'on-request',approvalsReviewer:'user',modelProvider:'fixture'});
  assert.equal(started.modelProvider,'fixture');
  assert.equal(started.approvalsReviewer,'user');
  const threadId = started.thread.id;
  for (const mode of ['deny','timeout']) {
    const {turn} = await a.rpc('turn/start',{threadId,input:[{type:'text',text:mode,text_elements:[]}]});
    const inTurn = (m,method) => m.method===method && (m.params?.turnId || m.params?.turn?.id)===turn.id;
    const result = await waitFor(()=>a.history.find(m=>inTurn(m,approval)||inTurn(m,'turn/completed')),mode);
    if (mode==='timeout') {
      assert.equal(result.method,approval);
      a.send({id:result.id,result:{decision:'decline'}});
    } else assert.equal(result.method,'turn/completed');
    const done = await waitFor(()=>a.history.find(m=>inTurn(m,'turn/completed')),mode+' completion');
    assert.equal(done.params.turn.status,'completed');
    const commands = a.history.filter(m=>inTurn(m,'item/completed') && m.params.item.type==='commandExecution');
    if (mode==='deny') {
      assert(denialReachedModel, 'The next model request must contain the fixture denial');
      assert.equal(commands.length,0);
    } else {
      assert.deepEqual(commands.map(m=>m.params.item.status),['declined']);
    }
    const seen = notices.filter(n=>n.turn===turn.id && n.session===threadId);
    console.log(mode, 'hook events:',seen.map(n=>n.name),'normal reviewer prompted:',result.method===approval);
    assert.deepEqual(seen.map(n=>n.name),events);
    assert.equal(seen[1].tool,'Bash');
    if (mcpLab) {
      assert.equal(seen[1].command, '/usr/bin/true');
      assert.equal(seen[1].reason, fixtureReason);
      assert.equal(realpathSync(seen[1].cwd), realpathSync(root));
      console.log('MCP received the exact fixture command, approval reason and session cwd.');
    }
  }
  assert.equal(modelCalls,4);
  console.log('PASS:', mcpLab?'MCP/HTTP':'command', 'hook denial and fallback in a temporary profile.');
}

async function interactiveTest(server,a) {
  const {createDesktopLab}=await import('./desktop-lab.mjs');
  const cwd=join(root,'empty');
  mkdirSync(cwd,{mode:0o700});
  const init=await a.rpc('thread/start',{cwd,sandbox:'read-only',
    approvalPolicy:'on-request',approvalsReviewer:'user',modelProvider:'fixture'});
  assert.equal(init.modelProvider,'fixture');
  preparing=true;
  await a.rpc('turn/start',{threadId:init.thread.id,input:[
    {type:'text',text:'局域网审批测试 · 临时会话',text_elements:[]}]});
  const first=await a.event('turn/completed');
  assert.equal(first.params.turn.status,'completed');
  assert.equal(modelCalls,1);
  preparing=false;
  modelCalls=0;
  desktop=await createDesktopLab(root,server.url,init.thread.id,{interactive:true});
  console.log('Launching isolated UI with a synthetic conversation.');
  await desktop.launch();
  const end=Date.now()+180000;
  let cancelled=false;
  const stop=()=>{cancelled=true;};
  process.on('SIGINT',stop);
  while(!cancelled && !desktop.pending() && Date.now()<end && desktop.stillRunning()) {
    await delay(1000);
  }
  process.off('SIGINT',stop);
  console.log('Desktop state',desktop.status(),'fixture model calls',modelCalls);
  const pending=desktop.pending();
  if(cancelled || !pending || modelCalls!==1) {
    console.log('LIMITED: no matching native request; no decision sent.');
    process.exitCode=2;
    return;
  }
  const {threadId,approvalId}=pending;
  await delay(4000);
  const {attach}=await import('./native-attach.mjs');
  const start=performance.now();
  observer=await attach({socketPath:join(root,'server-0.sock'),threadId,observe:true,
    onEvent:({method})=>observations.push({method,at:performance.now()})});
  assert(observer.waiting);
  await waitFor(()=>observations.some(e=>e.method===approval),'native pending replay');
  console.log('Observer received replay after',Math.round(performance.now()-start),'ms');
  const b=await connect(server,'b');
  assert((await b.rpc('thread/loaded/list')).data.includes(threadId));
  const joined=await b.rpc('thread/resume',{threadId,excludeTurns:true});
  assert(joined.thread.status.activeFlags.includes('waitingOnApproval'));
  const req=await b.event(approval);
  assert(req.id===approvalId && req.params.threadId===threadId);
  assertTestCommand(req);
  assert(desktop.pending()?.approvalId===req.id);
  console.log('Matched synthetic command. Declining only this fixture request.');
  b.send({id:req.id,result:{decision:'decline'}});
  const resolved=await b.event('serverRequest/resolved');
  assert.equal(resolved.params.requestId,req.id);
  await b.event('turn/completed');
  await delay(1000);
  console.log('Desktop API after decline',desktop.result(),'observer',observations.map(x=>x.method));
  assert(b.history.some(m=>m.params?.item?.id===req.params.itemId&&m.params.item.status==='declined'));
  assert(observations.some(e=>e.method==='item/agentMessage/delta' && e.at<fixtureCompletion));
  assert(observations.some(e=>e.method==='turn/completed'));
  await desktop.report();
  console.log('End of test, closing temporary window in 10s.');
  await delay(10000);
}

async function probe() {
  const version = execFileSync('codex', ['--version'], { cwd: root, env, encoding: 'utf8' }).trim();
  console.log(version);
  const port = await listen(fixture);
  writeFileSync(join(root, 'token'), token, { mode: 0o600 });
  writeFileSync(join(root, 'config.toml'), `
model = "gpt-5.4"
model_provider = "fixture"
approval_policy = "on-request"
approvals_reviewer = "user"
sandbox_mode = "read-only"
check_for_update_on_startup = false
cli_auth_credentials_store = "file"
[analytics]
enabled = false
[model_providers.fixture]
name = "Local protocol fixture"
base_url = "http://127.0.0.1:${port}/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`);
  if (hookLab) return probeHooks(port);
  const server = await startServer();
  if(interactive) {
    const a=await connect(server,'readiness');
    return interactiveTest(server,a);
  }
  const a = await connect(server, 'a');
  const started = await a.rpc('thread/start', { cwd: root, sandbox: 'read-only',
    approvalPolicy: 'on-request', approvalsReviewer: 'user', modelProvider: 'fixture' });
  assert.equal(started.modelProvider, 'fixture');
  const threadId = started.thread.id;
  const beforeTurn=process.argv.includes('--before-turn');
  async function openTestDesktop() {
    const {createDesktopLab} = await import('./desktop-lab.mjs');
    desktop = await createDesktopLab(root,server.url,threadId);
    await desktop.launch();
  }
  if(desktopLab && beforeTurn) await openTestDesktop();
  await a.rpc('turn/start', { threadId, input: [{ type: 'text', text: 'Run fixture.', text_elements: [] }] });
  const pending = await a.event(approval);
  if (desktopLab && !beforeTurn) await openTestDesktop();
  if (desktopLab && beforeTurn) await delay(1800);
  if(unixLab) {
    const {attach}=await import('./native-attach.mjs');
    const socketPath=join(root,'server-0.sock');
    const start=performance.now();
    observer=await attach({socketPath,threadId,observe:true,
      onEvent:({method})=>observations.push({method,at:performance.now()})});
    assert(observer.waiting);
    const request=await waitFor(()=>observations.find(e=>e.method===approval),'observer pending approval');
    console.log('Direct observer received a pending request in', Math.round(request.at-start),'ms');
  }
  const joining = performance.now();
  const b = await connect(server, 'b');
  assert((await b.rpc('thread/loaded/list')).data.includes(threadId));
  await b.rpc('thread/read', { threadId });
  assert(!b.history.some(m => m.method === approval));
  console.log('B: no pending approval after read alone');
  const joined = await b.rpc('thread/resume', { threadId, excludeTurns: true });
  const replay = await b.event(approval);
  assert(joined.thread.status.activeFlags.includes('waitingOnApproval'));
  assert.equal(replay.id, pending.id);
  assert.equal(replay.params.turnId, pending.params.turnId);
  assert.equal(replay.params.itemId, pending.params.itemId);
  assert.equal(replay.params.threadId, threadId);
  assertTestCommand(replay);
  console.log('B joined while pending:', joined.thread.status, 'approval replayed in',
    Math.round(performance.now()-joining), 'ms');

  const c = await connect(await startServer(), 'c');
  assert(!(await c.rpc('thread/loaded/list')).data.includes(threadId));
  if(unixLab) {
    const {attach}=await import('./native-attach.mjs');
    await assert.rejects(attach({socketPath:join(root,'server-1.sock'),threadId,observe:true}),
      {code:'NOT_LOADED_HERE'});
    console.log('PASS: direct observer refused the wrong server.');
  }
  const snapshot = await c.rpc('thread/read', { threadId });
  console.log('C separate server, same CODEX_HOME: read status =', snapshot.thread.status);
  async function inspect(phase) {
    const turns = await c.rpc('thread/turns/list', { threadId });
    const items = await c.rpc('thread/items/list', { threadId });
    console.log('C snapshot (' + phase + '):', turns.data.map(t => t.status), items.data.map(t => t.item.type));
  }
  const expectConflict = phase => assert.rejects(c.rpc('thread/resume', { threadId, excludeTurns: true }), error => {
    console.log('C resume (' + phase + '):', error.code, error.message.replaceAll(root, '<temp>').replaceAll(threadId, '<thread>'));
    return error.code === -32600 && /writer|locked|in use/i.test(error.message);
  });
  await inspect('pending');
  await expectConflict('pending');

  // Only decline. No positive approval is ever sent by this test.
  const declinedAt=performance.now();
  b.send({ id: replay.id, result: { decision: 'decline' } });
  for (const [client, req] of [[a, pending], [b, replay]]) {
    const resolved = await client.event('serverRequest/resolved');
    assert.equal(resolved.params.requestId, req.id);
    const delta = await client.event('item/agentMessage/delta');
    assert.equal(delta.params.delta, 'Fixture finished');
    const done = await client.event('turn/completed');
    assert.equal(done.params.turn.status, 'completed');
    const result = client.history.find(m => m.method === 'item/completed' && m.params.item.id === req.params.itemId);
    assert.equal(result.params.item.status, 'declined');
  }
  assert.equal(modelCalls, 2);
  console.log('PASS: B declined. Both A and B saw resolved, streamed text and completed.');
  if (unixLab) {
    const seen=method=>observations.find(e=>e.method===method)?.at;
    await waitFor(()=>seen('turn/completed'),'observer turn completion');
    assert(seen('serverRequest/resolved')>=declinedAt);
    assert(seen('item/agentMessage/delta')<fixtureCompletion);
    assert(seen('turn/completed')>=fixtureCompletion);
    console.log('PASS: direct observer saw resolved after',Math.round(seen('serverRequest/resolved')-declinedAt),
      'ms and delta',Math.round(fixtureCompletion-seen('item/agentMessage/delta')),'ms before fixture completion.');
    if (desktop) await desktop.report();
    return;
  }
  await inspect('idle');
  await expectConflict('idle');

  // Test the official CLI or the experimental JSON-RPC queue across two servers.
  const start = Date.now();
  if (apiQueue) {
    const result=await c.rpc('thread/queue/add',{
      threadId,clientUserMessageId:randomUUID(),
      input:[{type:'text',text:'Second fixture turn.',text_elements:[]}]
    });
    assert(result.queuedSubmission);
    console.log('C accepted thread/queue/add in',Date.now()-start,'ms');
  } else {
    execFileSync('codex', ['queue', '--thread', threadId, '--message=Second fixture turn.'],
      { env, cwd: root, timeout: 10000 });
  }
  await waitFor(() => a.history.filter(m => m.method === 'turn/started').length >= 2,
    'queued turn start', 25000);
  console.log('Queued follow-up picked up in', Date.now() - start, 'ms');
  const finished = await waitFor(() => a.history.filter(m => m.method === 'turn/completed')[1],
    'queued turn end');
  assert.equal(finished.params.turn.status, 'completed');
  assert.equal(modelCalls, 3);
  assert(!(await c.rpc('thread/loaded/list')).data.includes(threadId));
  console.log('PASS:',apiQueue?'RPC':'CLI','queued a follow-up consumed by the original server.');

  const input = text => [{ type: 'text', text, text_elements: [] }];
  const { turn } = await b.rpc('turn/start', { threadId, input: input('Hold this fixture turn.') });
  await waitFor(() => modelCalls >= 4, 'held model response');
  const steer = await b.rpc('turn/steer', {
    threadId, expectedTurnId: turn.id, input: input('Steer the fixture turn.'),
  });
  assert.equal(steer.turnId, turn.id);
  await b.rpc('turn/interrupt', { threadId, turnId: turn.id });
  for (const client of [a, b]) {
    const interrupted = await waitFor(() => client.history.find(m =>
      m.method === 'turn/completed' && m.params.turn.id === turn.id), 'interrupted turn');
    assert.equal(interrupted.params.turn.status, 'interrupted');
  }
  console.log('PASS: B started, steered and interrupted a turn. Both clients saw interrupted.');
}

try {
  await probe();
} finally {
  observer?.close();
  if (desktop) await desktop.close().catch(() => {process.exitCode=1; console.error('Desktop cleanup failed');});
  for (const socket of clients) socket.close();
  await Promise.all(children.map(async child => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    await exited;
    clearTimeout(timer);
  }));
  fixture.close();
  fixture.closeAllConnections();
  if (!desktop?.stillRunning()) {
    if(desktop) (await import('./desktop-lab.mjs')).prepareCleanup(root);
    rmSync(root, { recursive: true, force: true, maxRetries:3 });
  }
  else console.error('Test instance still running. Retained temporary directory:',root);
}
