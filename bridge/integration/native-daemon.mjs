// macOS laboratory only. A fresh managed daemon and isolated GUI profiles.
import { execFileSync,spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdirSync,existsSync,statSync } from 'node:fs';
import assert from 'node:assert/strict';
import { demo } from '../src/demo.mjs';
import { AppServerClient } from '../src/app-server-client.mjs';
import { prepareCleanup,testProcesses } from '../../research/desktop-lab.mjs';
const app='/Applications/ChatGPT.app',bin=app+'/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const lab=await demo({modelOnly:true}),root=lab.dir;
assert(/^\/private\/tmp\/codex-lan-probe-[a-zA-Z0-9]{6}$/.test(root));
assert.equal(statSync(root).mode&511,448);
const env={PATH:process.env.PATH,HOME:root,CODEX_HOME:root,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG,NO_PROXY:'127.0.0.1,localhost'};
const control=root+'/app-server-control/app-server-control.sock';
const options={cwd:root,env,encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe']};
const run=(...args)=>execFileSync(bin,args,options).trim();
const daemon=action=>JSON.parse(run('app-server','daemon',action));
const until=async(predicate,what,ms=14000)=>{let t=Date.now()+ms;do{let v=await predicate();if(v)return v;await delay(50)}while(Date.now()<t);throw Error('timeout '+what)};
function children(pid){
const r=execFileSync('/bin/ps',['-axww','-o','pid=,ppid=,comm='],{encoding:'utf8'}).trim().split('\n').map(l=>l.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean).map(([,p,a,name])=>({p:+p,a:+a,name}));
const ids=new Set([pid]);for(let i=0;i<8;i++)for(const row of r)if(ids.has(row.a))ids.add(row.p);return r.filter(row=>ids.has(row.p))}
const sockets=pid=>spawnSync('/usr/sbin/lsof',['-a','-nP','-p',String(pid),'-U','-FfnD'],{encoding:'utf8',timeout:3000}).stdout.trim().split('\n');
const clients=pid=>sockets(pid).filter(l=>l.startsWith('n->')).length;
let server,owner,marker,ui;
async function quitUI(){if(marker){for(const id of testProcesses(marker))if(testProcesses(marker).includes(id))process.kill(id,'SIGTERM');
await until(()=>testProcesses(marker).length===0,'desktop exit');marker=null;}}
async function launch(mode){
const prof=root+'/profile-'+mode;mkdirSync(prof,{mode:0o700});marker='--user-data-dir='+prof;
assert(!testProcesses(marker).length);
const extra=mode==='normal'?[]:mode==='daemon'?['--env','CODEX_APP_SERVER_USE_LOCAL_DAEMON=1']:['--env','CODEX_APP_SERVER_WS_URL=ws+unix://localhost'+control+':/rpc'];
execFileSync('/usr/bin/open',['-n','-g','-j','--env','CODEX_HOME='+root,'--env','CODEX_ELECTRON_USER_DATA_PATH='+prof,...extra,app,'--args',marker],{timeout:12000,stdio:'ignore'});
ui=await until(()=>testProcesses(marker)[0],'new window');
}
async function testDesktop(){
const status=async()=>{const {data}=await owner.request('mcpServerStatus/list',{serverName:'codex_app',detail:'toolsAndAuthOnly'});const e=data.find(x=>x.name==='codex_app');return {tools:Object.keys(e?.tools??{}).length,read:!!e?.tools?.read_thread}};
for(const mode of ['normal','daemon','explicit']){
const before=clients(server.pid);await launch(mode);const counts=[];for(let k=0;k<12;k++){await delay(700);counts.push(clients(server.pid)-before)}
assert(testProcesses(marker).includes(ui));
const apps=children(ui).filter(r=>r.name===bin).map(({p})=>{const cmd=spawnSync('/bin/ps',['-ww','-p',String(p),'-o','command='],{encoding:'utf8'}).stdout;return {p,command:cmd.trim().slice(0,360),server:/ app-server( |$)/.test(cmd),overrides:(cmd.match(/ (?:-c|--config) /g)||[]).length,listen:cmd.includes('--listen'),stdio:spawnSync('/usr/sbin/lsof',['-a','-nP','-p',String(p),'-d','0,1','-Fft'],{encoding:'utf8'}).stdout.split('\n').filter(v=>v.startsWith('t'))}});
console.log(mode,JSON.stringify({counts,apps,daemon:await status()}));await quitUI();await delay(1100);console.log('after quit',clients(server.pid)-before)}
assert.equal(lab.modelCalls(),0);
}
try{
assert(!existsSync(control));
server=daemon('start');assert(server.pid&&existsSync(control));
const version=daemon('version');assert.equal(version.socketPath,control);assert.equal(version.appServerVersion,version.cliVersion);
console.log('Test daemon',server.pid,version.backend,version.appServerVersion);
owner=new AppServerClient({endpoint:'ws+unix://localhost'+control+':/rpc'});await owner.connect();
await testDesktop();
}finally{
await quitUI();await owner?.close();
if(server||existsSync(control)){const o=daemon('stop');console.log('Test daemon',o.status,'remaining listener',existsSync(control));}
prepareCleanup(root);await lab.close()}

