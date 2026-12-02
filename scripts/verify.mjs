/** Sequential local verification; no automatic retries or production connections. */
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createServer } from 'node:net';
import { executeScripts } from '../client/test/run-suite.mjs';

const root=fileURLToPath(new URL('..',import.meta.url)),lane=process.argv[2]||'fast';
if(!['fast','full'].includes(lane))throw Error('Usage: node scripts/verify.mjs fast|full');
const output=resolve(root,'.cache/test-output',`verify-${lane}-${Date.now()}-${process.pid}`);mkdirSync(output,{recursive:true});
const env={...process.env,NEXT_PUBLIC_API_URL:'',API_PROXY_TARGET:'http://localhost:4651',NEXT_PUBLIC_WS_URL:'ws://localhost:4651/ws',NEXT_TELEMETRY_DISABLED:'1',DATABASE_URL:'',TEST_DATABASE_URL:'',PG_SESSION_URL:'',PG_TEST_URL:''};
let admin;const databases=[],results=[];
const unitSuites=['infrastructure','logic','collab','sync','history','mentions','timeline','dom','code-identity','offline-storage','dependencies','csp'];
const planned=['server-embedded',...(lane==='full'?['server-postgres']:[]),'server-types','client-build','client-types','client-lint',...unitSuites,...(lane==='full'?['stock-browser','code-browser','offline-browser','session-browser','dependency-browser','security-browser']:[])];
async function portsFree(){for(const port of [4650,4651])await new Promise((done,reject)=>{const p=createServer();p.once('error',reject);p.listen(port,'127.0.0.1',()=>p.close(done));});}
async function run(name,directory,args,extra={},timeoutMs=600000){
 const [result]=await executeScripts([{name,command:'bun',args,cwd:resolve(root,directory),env:{...env,...extra}}],{cwd:root,output,timeoutMs});results.push(result);return result;
}
async function database(prefix){const name=prefix+Date.now()+'_'+process.pid;await admin.query('CREATE DATABASE '+name);databases.push(name);const url=new URL(process.env.PG_TEST_URL);url.pathname='/'+name;return url.toString();}
async function stop(child){if(child.exitCode!==null||child.signalCode!==null)return;const closed=new Promise(done=>child.once('close',done));if(process.platform==='win32')await new Promise(done=>execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000},()=>done()));else child.kill();let timer;try{await Promise.race([closed,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Frontend cleanup deadline')),5000)})]);}finally{clearTimeout(timer)}}
try{
 if(lane==='full'){
  const target=new URL(process.env.PG_TEST_URL||'');if(!['127.0.0.1','localhost','[::1]'].includes(target.hostname))throw Error('Full verification requires an explicit loopback PG_TEST_URL; production databases are refused');
  const load=createRequire(resolve(root,'server/package.json'));const {Client}=load('pg');admin=new Client({connectionString:target.toString(),connectionTimeoutMillis:5000,query_timeout:15000});await admin.connect();
 }
 await run('server-embedded','server',['--no-env-file','test','--timeout','20000']);
 if(admin)await run('server-postgres','server',['--no-env-file','test','--timeout','20000'],{PG_TEST_URL:process.env.PG_TEST_URL});
 await run('server-types','server',['x','--no-install','tsc','--noEmit','--incremental','false']);
 await run('client-build','client',['run','build']);
 await run('client-types','client',['x','--no-install','tsc','--noEmit','--incremental','false']);
 await run('client-lint','client',['run','lint']);
 for(const suite of unitSuites)await run(suite,'client',['run','test:'+suite]);
 if(admin){
  await run('stock-browser','client',['run','test:browser'],{BROWSER_TEST_OUTPUT:resolve(output,'stock-browser')});
  try {
  await portsFree(); const code=await database('coherence_phase02_03c_code_');
  const frontend=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','4650'],{cwd:resolve(root,'client'),env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let frontendLog='';frontend.stdout.on('data',b=>{frontendLog+=b.toString()});frontend.stderr.on('data',b=>{frontendLog+=b.toString()});
  try{const deadline=Date.now()+30000;let ready=false;while(Date.now()<deadline){if(frontend.exitCode!==null)throw Error('Production frontend exited: '+frontend.exitCode);try{ready=frontendLog.includes('Ready in')&&(await fetch('http://localhost:4650/login',{signal:AbortSignal.timeout(500)})).ok;if(ready)break;}catch{}await new Promise(r=>setTimeout(r,100));}if(!ready)throw Error('Production frontend readiness deadline');await run('code-browser','client',['run','test:code-browser'],{CODE_TEST_DATABASE_URL:code,CODE_TEST_EVIDENCE:resolve(output,'code-browser')});}
  finally{await stop(frontend);writeFileSync(resolve(output,'code-frontend.txt'),frontendLog);}
  } catch(error){results.push({name:'code-browser',status:'failed',unexecuted:true,error:String(error)});}
  for(const [suite,prefix,urlKey,outKey]of [
   ['offline-browser','coherence_phase02b_03c_', 'OFFLINE_TEST_DATABASE_URL','OFFLINE_TEST_EVIDENCE'],
   ['session-browser','coherence_phase02c_03c_', 'SESSION_TEST_DATABASE_URL','SESSION_TEST_EVIDENCE'],
   ['dependency-browser','coherence_phase03a_03c_', 'DEPENDENCY_TEST_DATABASE_URL','DEPENDENCY_TEST_EVIDENCE'],
   ['security-browser','coherence_phase03b_03c_', 'SECURITY_TEST_DATABASE_URL','SECURITY_TEST_EVIDENCE'],
  ])try{await portsFree();await run(suite,'client',['run','test:'+suite],{[urlKey]:await database(prefix),[outKey]:resolve(output,suite)});}catch(error){results.push({name:suite,status:'failed',unexecuted:true,error:String(error)});}
 }
}catch(error){console.error(error);results.push({name:'orchestration',status:'failed',error:String(error)});}
finally{
 const cleanup=[];if(admin){for(const name of databases)try{await admin.query('DROP DATABASE '+name+' WITH (FORCE)');cleanup.push({name,dropped:true});}catch(error){cleanup.push({name,dropped:false,error:String(error)});results.push({name:'database cleanup',status:'failed'});}await admin.end();}
 writeFileSync(resolve(output,'verification.json'),JSON.stringify({lane,planned,results,unexecuted:planned.filter(name=>!results.some(r=>r.name===name&&!r.unexecuted)),databaseCleanup:cleanup,automaticRetries:0},null,2));
 console.log(`Verification ${lane}: ${results.filter(r=>r.status==='failed').length} failures. Evidence: ${output}`);process.exitCode=results.some(r=>r.status!=='passed')?1:0;
}
