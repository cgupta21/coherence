/** Explicit loopback PostgreSQL only. Each repetition owns a fresh disposable DB. */
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const root=fileURLToPath(new URL('..',import.meta.url)),mode=process.argv[2]||'micro',label=process.argv[3]||mode;
assert.match(label,/^[a-z0-9-]+$/);assert.ok(['micro','stall','deadline','disconnect','browser','protocol','retirement','memory'].includes(mode));
const target=new URL(process.env.PG_TEST_URL||'');assert.equal(target.hostname,'127.0.0.1');assert.equal(target.protocol,'postgresql:');
const load=createRequire(resolve(root,'server/package.json')),{Client}=load('pg');
const admin=new Client({connectionString:target.toString(),connectionTimeoutMillis:5000,query_timeout:15000});
const out=resolve(root,'.cache/phase04a',label);assert.ok(!existsSync(resolve(out,'runs.json')),'Choose a fresh evidence label');mkdirSync(out,{recursive:true});
const results=[];await admin.connect();
try{for(let n=1;n<=(mode==='micro'?3:1);n++){const name='coherence_phase04a_'+Date.now()+'_'+n;await admin.query('CREATE DATABASE '+name);const database=new URL(target);database.pathname='/'+name;
 const browser=['browser','protocol','retirement','memory'].includes(mode),dir=browser?'client':'server',script=mode==='micro'?'test/performance.bench.ts':mode==='stall'?'test/revalidation-stall.bench.ts':mode==='deadline'?'test/database-deadline.bench.ts':mode==='disconnect'?'test/database-disconnect.bench.ts':mode==='browser'?'test/performance-browser.ts':mode==='retirement'?'test/performance-retirement.ts':mode==='memory'?'test/performance-memory.ts':'test/performance-protocol.ts';
 const env={...process.env,NODE_ENV:'test',DATABASE_URL:'',TEST_DATABASE_URL:database.toString(),PERF_DATABASE_URL:database.toString(),PERF_OUTPUT:browser?resolve(out,'run-'+n):resolve(out,'run-'+n+'.json'),PERF_SAMPLES:'5'};
 const fd=openSync(resolve(out,'run-'+n+'.txt'),'w'),started=Date.now();let r;
 try{const child=spawn(browser?process.execPath:'bun',browser?['node_modules/tsx/dist/cli.mjs',script]:['--no-env-file',script],{cwd:process.env.BENCH_SERVER_DIR&&!browser?process.env.BENCH_SERVER_DIR:resolve(root,dir),env,stdio:['ignore',fd,fd],windowsHide:true});let timedOut=false,spawnError='';child.once('error',error=>{spawnError=error.message});const timer=setTimeout(()=>{timedOut=true;if(process.platform==='win32'&&child.pid)execFile('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000},()=>{});else child.kill();},mode==='browser'?2100000:300000);try{const status=await new Promise(done=>child.once('close',done));r={status,timedOut,error:spawnError};}finally{clearTimeout(timer)}}
 finally{closeSync(fd);await admin.query('DROP DATABASE '+name+' WITH (FORCE)');}
 results.push({run:n,exit:r.status,seconds:(Date.now()-started)/1000,databaseDropped:true,timedOut:r.timedOut,error:r.error||undefined});writeFileSync(resolve(out,'runs.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results.at(-1)));if(r.status!==0||r.timedOut||r.error){process.exitCode=1;break;}
}}finally{await admin.end();}
