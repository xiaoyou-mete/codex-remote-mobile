// Alternate desktop profile, direct Unix WebSocket, normal CLI login.
// Only the human at the keyboard can submit the uniquely tagged test prompt.
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,rmSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {prepareCleanup,testProcesses} from './desktop-lab.mjs';
import {apiClient,fail,serverAudit,temporaryServer} from './shared-server.mjs';
import {unixUrl} from './native-attach.mjs';

const app='/Applications/ChatGPT.app';
const commandMethod='item/commandExecution/requestApproval';
const tag='LAN-'+randomBytes(6).toString('hex');
const prompt='局域网审批测试 '+tag+'。请先发一条简短的进度消息。然后仅请求一次外部命令权限，用 exec_command 运行 /usr/bin/true，sandbox_permissions 为 require_escalated，justification 只写「'+tag+'」。请保留原有审核，不重试，不修改文件，不调用其他工具。最后报告这次请求的结果。';
const current=()=>Date.now();
const wait=async(check,ms,interval=100)=>{
  const until=current()+ms;
  do{if(await check())return true;await delay(interval);}while(current()<until);
  return false;
};

export function matchesTrial(m,{threadId,turnId,tag}){
  const p=m?.params;
  return m?.method===commandMethod && m.id!=null && p?.kind==='command' &&
    typeof threadId==='string' && p.threadId===threadId &&
    typeof turnId==='string' && p.turnId===turnId && typeof p.itemId==='string' &&
    /^LAN-[a-f0-9]{12}$/.test(tag) && p.reason===tag &&
    /^(?:\/bin\/(?:zsh|bash|sh) -lc )?\/usr\/bin\/true$/.test(p.command??'') &&
    !p.networkApprovalContext && !p.additionalPermissions &&
    (p.availableDecisions==null||p.availableDecisions.includes('decline'));
}

// Only consider a new turn on this fresh server. Never enumerate stored chat
// history or join a thread just because it is visible on the same account.
async function findTrial(client){
  const loaded=await client.rpc('thread/loaded/list',{limit:10});
  let threadId,thread;
  for(const candidate of loaded.data){
    const checked=await client.rpc('thread/read',{threadId:candidate,includeTurns:false});
    if(checked.thread.preview?.includes(tag)){threadId=candidate;thread=checked.thread;break}
  }
  if(!threadId||!thread||thread.status.type!=='active') return null;
  const {data:[turn]}=await client.rpc('thread/turns/list',{threadId,limit:1,
    itemsView:'full',sortDirection:'desc',deferImages:true});
  if(!turn||turn.status!=='inProgress')return null;
  const inputs=turn.items.filter(i=>i.type==='userMessage');
  if(inputs.length!==1 || inputs[0].content.map(i=>i.text??'').join('').trim()!==prompt)return null;
  return {threadId,turnId:turn.id,tag};
}

async function watch(socketPath,match,cancelled){
  const pending=new Map(),seen=new Set();
  let resolved=false,declined=false,declineId,done,firstText,commandResult;
  const observedAt=current();
  const observer=await apiClient(socketPath,m=>{
    const p=m.params;
    if(p?.threadId!==match.threadId)return;
    if(m.method==='serverRequest/resolved'){
      pending.delete(p.requestId);
      if(declineId!=null&&p.requestId===declineId) resolved=true;
      return;
    }
    if((p.turnId??p.turn?.id)!==match.turnId)return;
    if(m.method===commandMethod){
      if(matchesTrial(m,match))pending.set(m.id,{m,at:current()});
      else console.log('Other approval left with its original reviewer');
    }
    if(m.method==='item/agentMessage/delta'&&!firstText)firstText=current();
    if(m.method==='item/completed' && p.item?.type==='commandExecution')
      commandResult=p.item.status;
    if(m.method==='turn/completed')done={status:p.turn.status,at:current()};
    if(['turn/completed','item/started','item/completed','item/agentMessage/delta',commandMethod].includes(m.method) &&
       !seen.has(m.method)){seen.add(m.method);console.log('Received',m.method,current()-observedAt,'ms');}
  });
  try{
    const {threadId}=match;
    const state=await observer.rpc('thread/read',{threadId,includeTurns:false});
    if(state.thread.status.type!=='active')throw fail('NO_LONGER_ACTIVE');
    const joined=await observer.rpc('thread/resume',{threadId,excludeTurns:true});
    if(joined.thread.id!==threadId||joined.thread.status.type!=='active')throw fail('CHANGED');
    console.log('Joined exact trial, reviewer:',joined.approvalsReviewer);
    await wait(async()=>{
      if(done||cancelled())return true;
      if(!declined && pending.size===1 && joined.approvalsReviewer==='user'){
        const [{m,at}]=pending.values();
        if(current()-at<4500)return false;
        const {thread}=await observer.rpc('thread/read',{threadId,includeTurns:false});
        const {data:[turn]}=await observer.rpc('thread/turns/list',{
          threadId,limit:1,itemsView:'notLoaded',sortDirection:'desc'});
        if(!cancelled()&&thread.status.activeFlags?.includes('waitingOnApproval')&&
          turn?.id===match.turnId&&turn.status==='inProgress'&&pending.has(m.id)&&!done){
          declineId=m.id;
          observer.decline(declineId);
          declined=true;
          console.log('Decline sent for the tagged test only.');
        }
      }
      return false;
    },120000,200);
    await delay(400);
    console.log('Result:',{turn:done?.status??'unknown',textDelta:!!firstText,
      deltaBeforeEnd:!!firstText&&!!done&&firstText<=done.at,approval:seen.has(commandMethod),
      declined,resolved,commandResult:commandResult??'unknown'});
    if(!done || !firstText || !resolved || commandResult!=='declined')process.exitCode=2;
  }finally{observer.close();}
}

async function trial({client,socketPath,audit}){
  if(!audit.chatgpt||audit.hasLoadedThreads)throw fail('REQUIRES_SIGNED_IN_FRESH_SERVER');
  const root=mkdtempSync('/private/tmp/codex-lan-probe-');
  const gui=root+'/ui',isolatedHome=root+'/ui-home';
  for(const d of [gui,isolatedHome])mkdirSync(d,{mode:0o700});
  const marker='--user-data-dir='+gui;
  const running=()=>testProcesses(marker);
  let cancel=false;
  const stop=()=>{cancel=true;};
  process.on('SIGINT',stop);
  try{
    if(running().length)throw fail('PROFILE_ALREADY_RUNNING');
    execFileSync('/usr/bin/open',['-n','--env','CODEX_HOME='+isolatedHome,
      '--env','CODEX_ELECTRON_USER_DATA_PATH='+gui,
      '--env','CODEX_APP_SERVER_WS_URL='+unixUrl(socketPath),app,'--args',marker,
      'codex://new?prompt='+encodeURIComponent(prompt)],{stdio:'ignore',timeout:15000});
    if(!await wait(()=>running().length===1,10000,400))throw fail('UI_NOT_STARTED');
    console.log('New native trial window opened. Awaiting a manual send. Marker:',tag);
    let match,inspected=false;
    const started=current();
    let last=started;
    await wait(async()=>{
      if(cancel)return true;
      if(current()-last>4000) {
        last=current();
        if(!running().length){cancel=true;return true;}
      }
      if(!inspected && current()-started>=8000) {
        inspected=true;
        console.log('After GUI launch:',await serverAudit(client));
      }
      match=await findTrial(client);
      return !!match;
    },240000,200);
    if(match&&!cancel) {
      console.log('Matched the fresh native input.');
      await watch(socketPath,match,()=>cancel);
      if(!cancel)await wait(()=>cancel,15000,250);
    }else{
      console.log('No tagged native turn observed. No decision sent.');
      process.exitCode=2;
    }
  }finally{
    // Do not stop a new task if another turn has been started manually.
    let advised=false;
    while(running().length){
      const active=await client.rpc('thread/loaded/list',{limit:100});
      let busy=!!active.nextCursor;
      for(const threadId of active.data) {
        const {thread}=await client.rpc('thread/read',{threadId,includeTurns:false});
        if(thread.status.type==='active')busy=true;
      }
      if(!busy)break;
      if(!advised){console.log('Waiting for all tasks on the test instance to finish.');advised=true;}
      await delay(2000);
    }
    const pids=running();
    if(pids.length===1&&running()[0]===pids[0])process.kill(pids[0],'SIGTERM');
    if(await wait(()=>running().length===0,8000,250)){
      prepareCleanup(root);
      rmSync(root,{recursive:true,force:true,maxRetries:3});
      console.log('Trial window stopped and its temporary UI profile removed.');
    }else throw fail('TEST_WINDOW_STILL_OPEN');
    process.off('SIGINT',stop);
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await temporaryServer(trial,{approvalPolicy:'on-request',approvalsReviewer:'user'});}
  catch(e){console.error('Trial halted:',e.code||'UNKNOWN');process.exitCode=1;}
}
