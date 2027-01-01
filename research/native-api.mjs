// Desktop conversation diagnostic. Read-only App Server RPCs, no local storage access.
// Usage: node research/native-api.mjs [seconds] [thread UUID or codex://threads/UUID]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const seconds = Number(process.argv[2] ?? 20);
const threadId = (process.argv[3] || process.env.CODEX_THREAD_ID || '').replace(/^codex:\/\/threads\//, '');
if (!/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(threadId)) throw Error('Specify a native thread UUID');
if (!Number.isInteger(seconds) || seconds < 0 || seconds > 120) throw Error('Use 0–120 seconds');

const child = spawn('codex', ['app-server', '--stdio'], { stdio: ['pipe','pipe','ignore'] });
const closed = once(child, 'close');
const lines = createInterface({input:child.stdout, crlfDelay:Infinity});
const pending = new Map();
const visible = new Set(['userMessage','agentMessage','commandExecution','fileChange','mcpToolCall','plan','webSearch']);
let serial = 0, pushes = 0, requests = 0;
const send = m => child.stdin.write(JSON.stringify(m)+'\n');
const disconnected = () => {
  for (const handle of pending.values()) handle.reject(Error('Codex App Server disconnected'));
  pending.clear();
};
child.stdin.on('error', disconnected);
lines.on('close', disconnected);
lines.on('line', line => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method) {
    if (m.params?.threadId === threadId) {
      if (m.id != null) requests++;
      else if (/^(turn|item|thread)\//.test(m.method)) pushes++;
    }
    return;
  }
  const call = pending.get(m.id);
  if (!call) return;
  if (m.error) call.reject(Error(call.method+' failed ('+m.error.code+')'));
  else call.resolve(m.result);
});

function rpc(method, params) {
  const id = ++serial;
  const timeout = setTimeout(()=>pending.get(id)?.reject(Error('Timed out: '+method)),15000);
  return new Promise((resolve,reject)=>{
    pending.set(id,{resolve,reject,method});
    send({method,id,params});
  }).finally(()=>{ clearTimeout(timeout); pending.delete(id); });
}

async function loadedHere() {
  let cursor;
  do {
    const page = await rpc('thread/loaded/list',{cursor,limit:100});
    if (page.data.includes(threadId)) return true;
    cursor = page.nextCursor;
  } while (cursor);
  return false;
}

async function sample() {
  const {thread} = await rpc('thread/read',{threadId,includeTurns:false});
  if (thread.id !== threadId) throw Error('API returned a different thread');
  const {data:[turn]} = await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
  const items = turn ? (await rpc('thread/items/list',{
    threadId,limit:16,sortDirection:'desc'
  })).data : [];
  const selected = items.filter(e=>e.turnId===turn.id && visible.has(e.item.type));
  // Never emit content, thread IDs, commands, account details, paths or RPC error bodies.
  const signature = JSON.stringify([turn?.id, ...selected.map(e=>[e.item.id,e.completedAtMs])]);
  return {signature,status:thread.status.type,lastSavedTurn:turn?.status ?? null,
    recentTypes:selected.slice(0,5).map(e=>e.item.type)};
}

try {
  await rpc('initialize',{clientInfo:{name:'native_api_check',version:'0.1.0'},
    capabilities:{experimentalApi:false,requestAttestation:false}});
  send({method:'initialized'});
  console.log({loadedInThisServer:await loadedHere()});
  const start = Date.now();
  let previous, changes = 0, polls = 0;
  do {
    const {signature,...report} = await sample();
    polls++;
    if (previous !== signature) {
      if (previous !== undefined) changes++;
      console.log(JSON.stringify({elapsedMs:Date.now()-start,...report}));
    }
    previous = signature;
    if (Date.now()-start >= seconds*1000) break;
    await delay(1000);
  } while (true);
  console.log({polls,changes,pushes,requests,stillLoadedHere:await loadedHere()});
} finally {
  child.stdin.end();
  const timer = setTimeout(()=>child.kill('SIGKILL'),3000);
  await closed;
  clearTimeout(timer);
}
