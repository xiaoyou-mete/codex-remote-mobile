import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchesTrial} from './signed-in-trial.mjs';
const match={threadId:'thread1',turnId:'turn1',tag:'LAN-123456789abc'};
const request={method:'item/commandExecution/requestApproval',id:17,
  params:{threadId:match.threadId,turnId:match.turnId,itemId:'fixture',kind:'command',
    reason:match.tag,command:'/usr/bin/true',availableDecisions:['accept','decline']}};
test('only matches scoped harmless trial approval',()=>{
  assert(matchesTrial(request,match));
  for(const params of [{threadId:'another'},{turnId:'another'},{kind:'humanCommand'},
    {kind:'writeStdin'},{itemId:null},{reason:'different'},{command:'/usr/bin/true && echo more'},
    {additionalPermissions:{}},{networkApprovalContext:{}},{availableDecisions:['accept']}])
    assert(!matchesTrial({...request,params:{...request.params,...params}},match));
  assert(!matchesTrial({...request,id:null},match));
  assert(!matchesTrial({...request,method:'item/fileChange/requestApproval'},match));
});
