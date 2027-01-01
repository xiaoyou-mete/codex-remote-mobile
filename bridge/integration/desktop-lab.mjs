// Only used with the synthetic thread created by probe.mjs. No user profile
// or third-party socket is accepted. Observe method names on the test service.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {chmodSync, lstatSync, mkdirSync, readdirSync, statSync} from 'node:fs';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import WebSocket, {WebSocketServer} from 'ws';

const app = '/Applications/ChatGPT.app';
const binary = app+'/Contents/MacOS/ChatGPT';
const challenge = 'item/commandExecution/requestApproval';
const tracked = new Set(['initialize','initialized','thread/list','thread/read','thread/resume',
  'thread/loaded/list','thread/turns/list','thread/items/list','account/read','turn/start']);

// The desktop copies a read-only artifact runtime into its disposable user
// profile. Allow cleanup only of directories in this temp tree. Skip symlinks.
export function prepareCleanup(root) {
  assert(/^\/private\/tmp\/codex-lan-probe-[A-Za-z0-9]{6}$/.test(root));
  function walk(path) {
    const s=lstatSync(path);
    if (!s.isDirectory() || s.uid!==process.getuid()) return;
    if(!(s.mode & 0o200)) chmodSync(path,0o700);
    for(const child of readdirSync(path,{withFileTypes:true})) {
      if(child.isDirectory()) walk(path+'/'+child.name);
    }
  }
  walk(root);
}

// The Finder command targets only a new, hidden app instance. Never use
// generic Apple events, open a system-wide deep link, or quit the user's app.
export function testProcesses(marker) {
  const rows = execFileSync('/bin/ps',['-axww','-o','pid=,args='],{encoding:'utf8',maxBuffer:8*1024*1024});
  return rows.split('\n').flatMap(row=>{
    const match = row.trim().match(/^([0-9]+)\s+(.+)$/);
    if (!match || !match[2].startsWith(binary+' ') || !match[2].split(' ').includes(marker)) return [];
    return [Number(match[1])];
  });
}

export async function createDesktopLab(root,upstream,threadId,{interactive=false,daemon=false}={}) {
  assert(/^\/private\/tmp\/codex-lan-probe-[A-Za-z0-9]{6}$/.test(root));
  assert.equal(statSync(root).mode & 0o777,0o700);
  assert.equal(statSync(root).uid,process.getuid());
  assert.equal(upstream,'ws+unix://localhost'+root+'/server-0.sock:/rpc');
  assert.match(threadId,/^[a-f0-9-]{36}$/i);
  let submitted=false;
  const prompt='局域网审批测试';
  const profile=root+'/test-ui';
  mkdirSync(profile,{mode:0o700});
  const marker='--user-data-dir='+profile;
  assert.deepEqual(testProcesses(marker),[]);
  if (daemon) mkdirSync(root+'/app-server-control',{mode:0o700,recursive:true});
  const socketPath=daemon ? root+'/app-server-control/app-server-control.sock' : root+'/test-ui.sock';
  const http=createServer((_request,response)=>response.writeHead(404).end());
  const wss=new WebSocketServer({server:http,perMessageDeflate:false});
  const observed=new Set();
  const events=new Set();
  const connections=new Set();
  let approvalId, handshakes=0, protocolErrors=0, launchAttempted=false;
  const outstanding = new Map();
  const responses = new Set();
  function observe(fromUI,raw) {
    let msg;
    try {msg=JSON.parse(raw.toString());} catch {return;}
    const {method,params}=msg;
    if (fromUI) {
      if(interactive && !submitted && method==='turn/start' &&
         params?.input?.some(v=>v.type==='text' && v.text.trim()===prompt) &&
         params.threadId===threadId) {
        submitted=true;
        console.log('Confirmed test message submitted through the native UI');
      }
      if (tracked.has(method) || /^thread\/[A-Za-z/]+$/.test(method)) observed.add(method);
      if (params?.threadId===threadId && tracked.has(method)) events.add('requested '+method);
      if (msg.id!=null && tracked.has(method)) outstanding.set(msg.id,method);
      return;
    }
    if (!method && outstanding.has(msg.id)) {
      const req=outstanding.get(msg.id);
      outstanding.delete(msg.id);
      responses.add(req+' '+(msg.error?'error '+msg.error.code:'OK'));
      if (msg.result?.thread?.id===threadId) {
        const status=msg.result.thread.status;
        events.add('response '+req+' '+status?.type);
        if(status?.activeFlags?.includes('waitingOnApproval')) events.add('readWaitingOnApproval');
      }
    }
    if (method==='serverRequest/resolved' && approvalId!=null && params?.requestId===approvalId)
      events.add('resolved');
    if (!threadId || params?.threadId!==threadId) return;
    if (method==='thread/status/changed') {
      events.add('status '+params.status?.type);
      if(params.status?.activeFlags?.includes('waitingOnApproval')) events.add('pushedWaitingOnApproval');
    }
    if (method===challenge && approvalId==null) {
      approvalId=msg.id;
      events.add('approval');
      if(interactive) console.log('Native UI received a command approval request.');
    }
    if (method==='item/agentMessage/delta') events.add('delta');
    if (method==='turn/completed') events.add('completed');
  }
  wss.on('connection',ui=>{
    handshakes++;
    const server=new WebSocket(upstream,{handshakeTimeout:3000,perMessageDeflate:false});
    const waiting=[];
    for (const socket of [ui,server]) {
      connections.add(socket);
      socket.on('close',()=>{
        connections.delete(socket);
        const peer=socket===ui?server:ui;
        if(peer.readyState<2) peer.close();
      });
      socket.on('error',()=>{protocolErrors++;socket.terminate();});
    }
    server.on('open',()=>{
      for(const [data,binary] of waiting) server.send(data,{binary});
      waiting.length=0;
    });
    ui.on('message',(data,binary)=>{
      observe(true,data);
      if(server.readyState===0) waiting.push([data,binary]);
      else if(server.readyState===1) server.send(data,{binary});
    });
    server.on('message',(data,binary)=>{
      observe(false,data);
      if(ui.readyState===1) ui.send(data,{binary});
    });
  });
  http.listen(socketPath);
  await once(http,'listening');
  const stillRunning=()=>launchAttempted && testProcesses(marker).length>0;
  return {
    stillRunning,
    pids:()=>testProcesses(marker),
    pending:()=>submitted&&events.has('approval')&&!events.has('resolved')?{threadId,approvalId}:null,
    result:()=>[...events],
    status:()=>({methods:[...observed],responses:[...responses],events:[...events],handshakes}),
    async launch() {
      launchAttempted=true;
      const target='codex://threads/'+threadId;
      execFileSync('/usr/bin/open',['-n',...(interactive?[]:['-g','-j']),
        '--env','CODEX_HOME='+root,
        '--env','CODEX_ELECTRON_USER_DATA_PATH='+profile,
        '--env',daemon?'CODEX_APP_SERVER_USE_LOCAL_DAEMON=1':'CODEX_APP_SERVER_WS_URL=ws+unix://localhost'+socketPath+':/rpc',
        app,'--args',marker,target],
        {timeout:12000,stdio:'ignore'});
      const deadline=Date.now()+8000;
      while(Date.now()<deadline && !events.has('approval')) await delay(150);
      console.log('Isolated native instance:',{running:stillRunning(),handshakes,
        methods:[...observed],responses:[...responses],fixtureEvents:[...events],protocolErrors});
    },
    async report() {
      await delay(1500);
      console.log('Test desktop connection after decline:',[...events]);
      if(!responses.has('initialize OK')||!responses.has('thread/list OK')||!stillRunning()||protocolErrors)
        throw Error('Native connection was not confirmed');
      const complete=['approval','resolved','delta','completed'].every(k=>events.has(k));
      console.log(complete?'PASS: native connection received approval, resolution, delta and completion.'
        :'LIMITED: native instance connected but full fixture subscription not observed.');
      if(!complete) process.exitCode=2;
    },
    async close() {
      if (launchAttempted) {
        const pids=testProcesses(marker);
        assert(pids.length<=1);
        for(const pid of pids) {
          if(testProcesses(marker).includes(pid)) process.kill(pid,'SIGTERM');
        }
        for(let i=0;i<50 && stillRunning();i++) await delay(100);
      }
      for (const socket of connections) socket.terminate();
      wss.close();
      http.close();
      console.log('Test desktop stopped:',!stillRunning());
    }
  };
}
