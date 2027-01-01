// Temporary local App Server using the signed-in CLI's own normal login.
// No credential files, GUI traffic, model output or account fields are logged.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,chmodSync,lstatSync,rmSync,realpathSync} from 'node:fs';
import {dirname} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import WebSocket from 'ws';
import {unixUrl} from './native-attach.mjs';

const binary='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const safeMethods=new Set(['initialize','account/read','thread/loaded/list','mcpServerStatus/list',
  'thread/read','thread/turns/list','thread/items/list','thread/resume']);
export const fail=code=>Object.assign(new Error(String(code)),{code});

export async function apiClient(socketPath,onEvent=()=>{}) {
  const socket=new WebSocket(unixUrl(socketPath),{handshakeTimeout:3500,perMessageDeflate:false});
  const pending=new Map();
  let next=0;
  const close=()=>socket.terminate();
  socket.on('error',()=>close());
  socket.once('close',()=>{
    for(const p of pending.values()) p.reject(fail('DISCONNECTED'));
  });
  socket.on('message',buf=>{
    let m;
    try{m=JSON.parse(buf.toString());}catch{close();return;}
    if(m.method) {onEvent(m);return;}
    const p=pending.get(m.id);
    if(p) m.error?p.reject(fail(m.error.code)):p.resolve(m.result);
  });
  async function rpc(method,params={}) {
    if(!safeMethods.has(method)) throw fail('UNSUPPORTED_METHOD');
    if(socket.readyState!==WebSocket.OPEN) throw fail('DISCONNECTED');
    const id=++next;
    const timer=setTimeout(()=>pending.get(id)?.reject(fail('TIMEOUT')),14000);
    try{
      return await new Promise((resolve,reject)=>{
        pending.set(id,{resolve,reject});
        socket.send(JSON.stringify({id,method,params}));
      });
    }finally{clearTimeout(timer);pending.delete(id);}
  }
  try{
    await once(socket,'open');
    await rpc('initialize',{clientInfo:{name:'native_compatibility_probe',version:'0.2.0'},
      capabilities:{experimentalApi:true,requestAttestation:false}});
    socket.send(JSON.stringify({method:'initialized'}));
    // Only expose a decline for an outstanding command in a verified trial.
    const decline=(id)=>socket.send(JSON.stringify({id,result:{decision:'decline'}}));
    return {rpc,close,decline};
  }catch(e){close();throw e;}
}

export async function serverAudit(client) {
  const info=await client.rpc('account/read',{refreshToken:false});
  const loaded=await client.rpc('thread/loaded/list',{limit:1});
  const desktop=await client.rpc('mcpServerStatus/list',{
    serverName:'codex_app',detail:'toolsAndAuthOnly',limit:10
  });
  const entry=desktop.data.find(s=>s.name==='codex_app');
  return {chatgpt:info.account?.type==='chatgpt',workspaceRouting:!!info.workspaceRouting,
    hasLoadedThreads:loaded.data.length>0,desktopMcpListed:!!entry,
    desktopToolCount:Object.keys(entry?.tools??{}).length,
    toolsError:!!entry?.toolsError,
    readThreadTool:!!entry?.tools?.read_thread};
}

export async function temporaryServer(run,{approvalPolicy='on-request',approvalsReviewer='user'}={}) {
  if(process.platform!=='darwin') throw fail('MACOS_REQUIRED');
  const dir=mkdtempSync('/private/tmp/codex-share-check-');
  chmodSync(dir,0o700);
  const socketPath=dir+'/server.sock';
  const env={HOME:homedir(),PATH:process.env.PATH,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG};
  const child=spawn(binary,['app-server','--listen','unix://'+socketPath,
    '-c','approval_policy='+approvalPolicy,'-c','approvals_reviewer='+approvalsReviewer],
    {cwd:homedir(),env,stdio:'ignore'});
  const stopped=new Promise(resolve=>child.once('close',resolve));
  child.on('error',()=>{});
  let client;
  try {
    for(let i=0;i<100;i++){
      if(child.exitCode!=null||child.signalCode!=null||!child.pid) throw fail('SERVER_EXITED');
      let s;
      try{s=lstatSync(socketPath);}catch(e){if(e.code!=='ENOENT')throw e;}
      if(s){
        if(s.uid!==process.getuid()) throw fail('WRONG_OWNER');
        if(s.isSymbolicLink()){
          const target=realpathSync(socketPath),parent=lstatSync(dirname(target));
          if(parent.uid!==process.getuid() || (parent.mode & 0o077)!==0) throw fail('UNSAFE_PARENT');
          s=lstatSync(target);
        }
        if(!s.isSocket()||s.uid!==process.getuid()) throw fail('WRONG_SOCKET');
        try{client=await apiClient(socketPath);break;}
        catch(e){if(e.code!=='ECONNREFUSED') throw e;}
      }
      await delay(100);
    }
    if(!client) throw fail('NO_LISTENER');
    const audit=await serverAudit(client);
    console.log('Temporary Unix server:',audit);
    await run({client,socketPath,audit,child});
  } finally {
    client?.close();
    if(child.pid&&child.exitCode==null&&child.signalCode==null) {
      child.kill('SIGTERM');
      const timer=setTimeout(()=>child.kill('SIGKILL'),4000);
      await stopped;
      clearTimeout(timer);
    }
    rmSync(dir,{recursive:true,force:true,maxRetries:2});
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await temporaryServer(async({audit})=>{
    if(!audit.chatgpt||!audit.readThreadTool) console.log('LIMITED: not equivalent to the desktop session.');
  });}catch(err){console.error('Probe failed:',err.code||'UNKNOWN');process.exitCode=1;}
}
