/** Explicit benchmark-only preload. Not loaded by application or normal tests. */
import { writeFileSync } from "node:fs";
import { db, databaseDiagnostics } from "../src/db";
import { synchronizationDiagnostics } from "../src/sync";
const output=process.env.PERF_METRICS_PATH;
if(!output)throw Error("Benchmark metrics require an explicit output path");
const counts={queries:0,writes:0,writeBytes:0,queryMs:0,activeQueries:0,maxActiveQueries:0,eventLoopLagMaxMs:0};
for(const method of ["get","query","run"] as const){const original=db[method].bind(db);(db as any)[method]=async(sql:string,args?:unknown[],options?:unknown)=>{const t=performance.now();counts.queries++;counts.activeQueries++;counts.maxActiveQueries=Math.max(counts.maxActiveQueries,counts.activeQueries);if(method==="run"&&/UPDATE documents\s+SET document_state/.test(sql)){counts.writes++;counts.writeBytes+=(args?.[0] as Uint8Array)?.byteLength||0;}try{if(process.env.PERF_STALL_AUTH==="1"&&sql.includes("authorization sweep"))await new Promise(()=>{});return await (original as any)(sql,args,options)}finally{counts.activeQueries--;counts.queryMs+=performance.now()-t;}};}
let last=performance.now();setInterval(()=>{const now=performance.now();counts.eventLoopLagMaxMs=Math.max(counts.eventLoopLagMaxMs,now-last-100);last=now},100).unref();
setInterval(()=>writeFileSync(output,JSON.stringify({at:Date.now(),pid:process.pid,memory:process.memoryUsage(),database:databaseDiagnostics(),sync:synchronizationDiagnostics(),counts})),500).unref();
