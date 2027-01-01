// Direct client for an *existing* Codex Unix listener. Never boots a daemon,
// sends a message, or answers approvals. Only --observe joins the target.
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
import WebSocket from 'ws';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const approvals=new Set(['item/commandExecution/requestApproval',
  'item/fileChange/requestApproval','item/permissions/requestApproval']);
const updates=new Set(['turn/started','turn/completed','item/started','item/completed',
  'item/agentMessage/delta','item/commandExecution/outputDelta','thread/status/changed']);
const failure=(code)=>Object.assign(new Error(String(code)),{code});

export function unixUrl(path) {
  if(!isAbsolute(path)||/[:?#%\0]/.test(path)) throw failure('UNSUPPORTED_SOCKET_PATH');
  return 'ws+unix://localhost'+path+':/rpc';
}

export async function attach({socketPath,threadId,observe=false,onEvent=()=>{}}) {
  if(!uuid.test(threadId)) throw failure('INVALID_THREAD');
  const ws=new WebSocket(unixUrl(socketPath),{handshakeTimeout:3500,perMessageDeflate:false});
  const requests=new Map(), pending=new Set();
  let sequence=0,disconnected=false;
  const close=()=>{ if(ws.readyState<2) ws.terminate(); };
  const closed=new Promise(resolve=>ws.once('close',()=>{
    disconnected=true;
    for(const req of requests.values()) req.reject(failure('DISCONNECTED'));
    pending.clear();resolve();
  }));
  ws.on('error',()=>close());
  const send=m=>ws.send(JSON.stringify(m));
  function rpc(method,params) {
    if(disconnected) throw failure('DISCONNECTED');
    const id=++sequence;
    const timer=setTimeout(()=>requests.get(id)?.reject(failure('RPC_TIMEOUT')),6000);
    return new Promise((resolve,reject)=>{
      requests.set(id,{resolve,reject});
      send({id,method,params});
    }).finally(()=>{clearTimeout(timer);requests.delete(id);});
  }
  ws.on('message',raw=>{
    let m;
    try{m=JSON.parse(raw.toString());}catch{close();return;}
    const {method,params,id}=m;
    if(!method) {
      const req=requests.get(id);
      if(req) m.error?req.reject(failure(m.error.code)):req.resolve(m.result);
      return;
    }
    if(method==='serverRequest/resolved' && pending.delete(params?.requestId)){
      onEvent({method});return;
    }
    if(params?.threadId!==threadId) return;
    if(approvals.has(method)&&id!=null) {
      pending.add(id);onEvent({method});return;
    }
    if(updates.has(method)) onEvent({method});
  });
  try{
    await once(ws,'open');
    await rpc('initialize',{clientInfo:{name:'lan_native_observer',version:'0.1.0'},
      capabilities:{experimentalApi:false,requestAttestation:false}});
    send({method:'initialized'});
    let cursor,loaded=false;
    do{
      const page=await rpc('thread/loaded/list',{limit:100,cursor});
      loaded=page.data.includes(threadId);
      cursor=page.nextCursor;
    }while(!loaded && cursor);
    if(!loaded) throw failure('NOT_LOADED_HERE');
    const {thread}=await rpc('thread/read',{threadId,includeTurns:false});
    if(thread.id!==threadId||thread.status?.type!=='active') throw failure('NOT_ACTIVE_HERE');
    if(observe) {
      const joined=await rpc('thread/resume',{threadId,excludeTurns:true});
      if(joined.thread.id!==threadId||joined.thread.status?.type!=='active') throw failure('TURN_CHANGED');
    }
    return {close,closed,waiting:thread.status.activeFlags?.includes('waitingOnApproval')??false};
  }catch(err){close();throw err;}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const args=process.argv.slice(2);
  const observe=args.includes('--observe');
  const [id=process.env.CODEX_THREAD_ID||'',path]=args.filter(a=>a!=='--observe');
  const socketPath=path||join(process.env.CODEX_HOME||join(homedir(),'.codex'),
    'app-server-control','app-server-control.sock');
  try{
    const client=await attach({threadId:id.replace(/^codex:\/\/threads\//,''),socketPath,observe,
      onEvent:e=>console.log(e.method)});
    console.log({loaded:true,active:true,waitingOnApproval:client.waiting,joined:observe});
    if(observe){
      const timer=setTimeout(client.close,30000);
      try{await client.closed;}finally{clearTimeout(timer);}
    }
    client.close();
  }catch(e){
    console.error('Attach unavailable:',e.code||'CONNECTION_ERROR');
    process.exitCode=2;
  }
}
