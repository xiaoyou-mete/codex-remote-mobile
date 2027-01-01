// Local-only diagnostic for native Desktop JSONL sessions. No IPC, network or writes.
import { DatabaseSync } from 'node:sqlite';
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export function visibleEvent(row, id) {
  if (row.type !== 'event_msg') return;
  const p = row.payload;
  if (!p || (p.thread_id && p.thread_id !== id) || !p.turn_id) return;
  const turn = p.turn_id;
  const timestamp = Date.parse(row.timestamp);
  if (['task_started','task_complete','turn_aborted'].includes(p.type))
    return {turn, timestamp, kind:p.type};
  if (p.type !== 'item_completed') return;
  const item = p.item;
  if (!item) return;
  switch (item.type) {
    case 'UserMessage': return {turn,timestamp,kind:'user_message'};
    case 'AgentMessage':
      if (!['commentary','final_answer'].includes(item.phase)) return;
      return {turn,timestamp,kind:item.phase};
    case 'CommandExecution':
    case 'FileChange':
      return {turn,timestamp,kind:item.type,
        status:['completed','failed','declined'].includes(item.status) ? item.status : 'unknown'};
    default: return; // No reasoning, tool contents or approval guesses.
  }
}

// Preserve incomplete UTF-8 and partial JSON between writes, skip giant binary records.
export function decoderFor(id, receive) {
  const utf8 = new StringDecoder('utf8');
  let pending = '', oversized = false;
  return bytes => {
    const lines = utf8.write(bytes).split('\n');
    for (const [index,part] of lines.entries()) {
      if (pending.length + part.length > 8*1024*1024) oversized = true;
      if (!oversized) pending += part;
      if (index === lines.length-1) break;
      let row;
      if (!oversized && pending) {
        try { row = JSON.parse(pending); } catch { /* Skip an invalid record. */ }
      }
      pending = '';
      oversized = false;
      const event = row && visibleEvent(row,id);
      if (event) receive(event);
    }
  };
}

function rolloutFor(id) {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id ?? '')) throw Error('Choose one native thread UUID');
  const home = realpathSync(process.env.CODEX_HOME || join(homedir(),'.codex'));
  const db = new DatabaseSync(join(home,'state_5.sqlite'),{readOnly:true});
  try {
    const path = db.prepare('SELECT rollout_path FROM threads WHERE id=? AND archived=0').get(id)?.rollout_path;
    if (!path) throw Error('No active local history for that thread');
    const file = realpathSync(isAbsolute(path)?path:join(home,path));
    if (!file.startsWith(join(home,'sessions') + '/') || !file.endsWith('-'+id+'.jsonl'))
      throw Error('Unsupported storage format, refusing to monitor');
    return file;
  } finally { db.close(); }
}

export function followNative(id, onSnapshot, onEvent, onError) {
  const path = rolloutFor(id);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const original = fstatSync(fd);
  let position=0, live=false, closed=false, watcher, timer, latest;
  const buf = Buffer.alloc(128*1024);
  const consume = decoderFor(id,event => {
    if (event.kind === 'task_started') latest = {turn:event.turn, state:'started', counts:{}};
    if (event.turn !== latest?.turn) return;
    latest.counts[event.kind] = (latest.counts[event.kind] || 0) + 1;
    if (['task_complete','turn_aborted'].includes(event.kind)) latest.state=event.kind;
    if (live) onEvent(event);
  });
  function stop() {
    if (closed) return;
    closed=true;
    clearInterval(timer);
    watcher?.close();
    closeSync(fd);
  }
  function drain() {
    if (closed) return;
    try {
      const stat = statSync(path);
      if (stat.dev!==original.dev || stat.ino!==original.ino || stat.size<position)
        throw Error('History rotated or truncated, re-open it before continuing');
      while (position < stat.size) {
        const n = readSync(fd,buf,0,Math.min(buf.length,stat.size-position),position);
        if (!n) break;
        position += n;
        consume(buf.subarray(0,n));
      }
    } catch (e) { stop(); onError(e); }
  }
  try {
    watcher=watch(path,drain);
    watcher.once('error',e=>{stop();onError(e);});
    timer=setInterval(drain,1000);
    drain();
    if (!closed) {
      onSnapshot({state:latest?.state??'unknown',counts:{...latest?.counts}});
      live=true;
    }
    return stop;
  } catch(e) { stop(); throw e; }
}

if (import.meta.main) {
  const seconds=Number(process.argv[2] ?? 30);
  if (!Number.isFinite(seconds)||seconds<1||seconds>600) throw Error('Use 1–600 seconds');
  const delays=[];
  const stop=followNative(process.argv[3] || process.env.CODEX_THREAD_ID,
    snap=>console.log('snapshot', JSON.stringify(snap)),
    ({kind,status,timestamp})=>{
      const ms=Date.now()-timestamp;
      if (Number.isFinite(ms)&&ms>=0) delays.push(ms);
      console.log('live',JSON.stringify({kind,status,recordToReaderMs:ms}));
    },e=>{console.error(e.message);process.exitCode=1;});
  const finish=()=>{
    stop();
    clearTimeout(limit);
    delays.sort((a,b)=>a-b);
    console.log('summary',JSON.stringify({samples:delays.length,minMs:delays.at(0),maxMs:delays.at(-1)}));
  };
  const limit=setTimeout(finish,seconds*1000);
  process.once('SIGINT',finish);
  process.once('SIGTERM',finish);
}
