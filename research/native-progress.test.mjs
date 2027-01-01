import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decoderFor,visibleEvent} from './native-progress.mjs';

const id='fixture';
const sample=(type,item)=>({type:'event_msg',timestamp:'2026-12-27T17:00:00.000Z',
  payload:{type,thread_id:id,turn_id:'turn',item}});
const event=(type,fields)=>sample('item_completed',{type,...fields});

test('Only the selected thread and visible event types pass',()=>{
  const other=sample('task_complete');
  other.payload.thread_id='other';
  for(const e of [other,event('Reasoning'), event('AutomaticApprovalReview'),
    event('AgentMessage',{phase:'analysis'}),{type:'response_item',payload:{type:'message'}}])
    assert.equal(visibleEvent(e,id),undefined);
});
test('Does not expose message text, commands or file data',()=>{
  for (const e of [event('UserMessage',{content:'private'}),
    event('AgentMessage',{content:'private',phase:'commentary'}),
    event('CommandExecution',{command:'private',aggregated_output:'private',status:'completed'}),
    event('FileChange',{changes:'private',status:'completed'})]) {
    const result=visibleEvent(e,id);
    assert(result);
    assert(!JSON.stringify(result).includes('private'));
  }
});
test('Split UTF-8, incomplete last line, bad JSON and multiple events',()=>{
  const out=[];
  const decode=decoderFor(id,e=>out.push(e.kind));
  const rows=[sample('task_started'),event('AgentMessage',{content:'中文',phase:'final_answer'}),sample('turn_aborted')];
  const bytes=Buffer.from('broken\n'+rows.map(r=>JSON.stringify(r)).join('\n'));
  for(const byte of bytes) decode(Buffer.from([byte]));
  assert.deepEqual(out,['task_started','final_answer']);
  decode(Buffer.from('\n'));
  assert.deepEqual(out,['task_started','final_answer','turn_aborted']);
});
test('Final response alone cannot finish a task',()=>{
  assert.equal(visibleEvent(event('AgentMessage',{phase:'final_answer'}),id).kind,'final_answer');
  assert.equal(visibleEvent(sample('task_complete'),id).kind,'task_complete');
});
