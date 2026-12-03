/** Isolated PostgreSQL server-function benchmark; no browser/network latency claim. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import * as Y from "yjs";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import * as protocol from "y-protocols/sync";
import type { ConnData } from "../src/sync";
import { summarize } from "../src/kinds";

const url = new URL(process.env.TEST_DATABASE_URL || "");
assert.equal(url.hostname, "127.0.0.1"); assert.match(url.pathname, /^\/coherence_phase04a_[a-z0-9_]+$/);
const { db, uid, closeDatabase, databaseDiagnostics } = await import("../src/db");
const { getRoom, initialDoc, onOpen, onClose, onMessage, revalidateConnections, disposeAllRooms } = await import("../src/sync");
const output = process.env.PERF_OUTPUT || "../.cache/phase04a/benchmark.json";
const samples = Number(process.env.PERF_SAMPLES || 5);
const delay = Number(process.env.PERF_DB_DELAY_MS || 0);
const quantiles = (values: number[]) => { const a=[...values].sort((a,b)=>a-b); return { samples:a.length,p50:a[Math.floor((a.length-1)*.5)]??0,p95:a[Math.ceil((a.length-1)*.95)]??0,p99:a[Math.ceil((a.length-1)*.99)]??0 }; };
let queries=0,writes=0,writeBytes=0,queryMs=0,activeQueries=0,maxActiveQueries=0;
const originals = { get:db.get.bind(db), query:db.query.bind(db), run:db.run.bind(db) };
for (const method of ["get","query","run"] as const) {
  (db as any)[method] = async (sql: string, args?: unknown[], options?: unknown) => {
    queries++; activeQueries++;maxActiveQueries=Math.max(maxActiveQueries,activeQueries);const t=performance.now();
    try { if(delay&&/^\s*(?:\/\* authorization sweep \*\/\s*)?(?:SELECT|WITH)/.test(sql))await Bun.sleep(delay);if(method==="run"&&/UPDATE documents\s+SET document_state/.test(sql)){writes++;writeBytes+=(args?.[0] as Uint8Array)?.byteLength||0;}
      return await (originals[method] as any)(sql,args,options);
    } finally {queryMs+=performance.now()-t;activeQueries--;}
  };
}
const results: unknown[]=[];
async function workload(collaborators:number,bytes:number) {
 const ids=Array.from({length:collaborators},()=>uid()),id=uid();for(const user of ids)await db.run("INSERT INTO users(id,name,email,created_at) VALUES($1,'Synthetic',$2,$3)",[user,user+"@performance.test",Date.now()]);
 const seed=initialDoc("Benchmark","",[],"note",false),d=new Y.Doc();Y.applyUpdate(d,seed.state);const p=new Y.XmlElement("paragraph"),text=new Y.XmlText();text.insert(0,"x".repeat(Math.max(1,bytes-160)));p.insert(0,[text]);d.getXmlFragment("default").insert(0,[p]);const state=Y.encodeStateAsUpdate(d);d.destroy();
 await db.run("INSERT INTO documents(id,owner_id,title,category,document_state,created_at,updated_at) VALUES($1,$2,'Benchmark','note',$3,$4,$4)",[id,ids[0],state,Date.now()]);for(const user of ids.slice(1))await db.run("INSERT INTO document_collaborators(doc_id,user_id,role,created_at) VALUES($1,$2,'editor',$3)",[id,user,Date.now()]);
 const clients=ids.map(()=>new Y.Doc());clients.forEach(c=>Y.applyUpdate(c,state));let messages=0,broadcastBytes=0,recipientAt=0;
 const sockets=ids.map((user,i)=>({data:{userId:user,userName:"Synthetic",docId:id,role:i?"editor":"owner",tokenVersion:0,expiresAt:Date.now()+3600000,controlled:new Set()} as ConnData,sendBinary(message:Uint8Array){messages++;broadcastBytes+=message.length;const decoder=decoding.createDecoder(message);if(decoding.readVarUint(decoder)===0){const subtype=decoding.readVarUint(decoder);if(subtype===1||subtype===2){Y.applyUpdate(clients[i],decoding.readVarUint8Array(decoder));recipientAt=performance.now();}}return message.length;},close(){},getBufferedAmount:()=>0} as unknown as Parameters<typeof onOpen>[0]));
 for(const socket of sockets)await onOpen(socket);const room=await getRoom(id);const sweepMs:number[]=[],editMs:number[]=[],recipientMs:number[]=[],ackMs:number[]=[],encodeMs:number[]=[],previewMs:number[]=[];const before={queries,writes,writeBytes,queryMs};const deadlineBefore=databaseDiagnostics?.().deadlines;maxActiveQueries=0;
 for(let sample=0;sample<samples;sample++){
  let t=performance.now();await revalidateConnections();sweepMs.push(performance.now()-t);
  t=performance.now();Y.encodeStateAsUpdate(room.doc);encodeMs.push(performance.now()-t);t=performance.now();summarize(room.doc,"note");previewMs.push(performance.now()-t);
  const start=performance.now();for(let i=0;i<clients.length;i++){const doc=clients[i],text=doc.getXmlFragment("default").get(0) as Y.XmlElement;let update:Uint8Array|undefined;const capture=(u:Uint8Array)=>{update=u};doc.on("update",capture);(text.get(0) as Y.XmlText).insert(0,`[${sample}:${i}]`);doc.off("update",capture);const enc=encoding.createEncoder();encoding.writeVarUint(enc,0);protocol.writeUpdate(enc,update!);const t=performance.now();onMessage(sockets[i],encoding.toUint8Array(enc));editMs.push(performance.now()-t);if(collaborators>1)recipientMs.push(recipientAt-t);}
  await Promise.all(sockets.map(()=>room.whenDurable()));ackMs.push(performance.now()-start);
 }
 const counts={queries:queries-before.queries,writes:writes-before.writes,writeBytes:writeBytes-before.writeBytes,queryMs:queryMs-before.queryMs,maxActiveQueries};const row=await db.get<{document_state:Uint8Array}>("SELECT document_state FROM documents WHERE id=$1",[id]);const persisted=new Y.Doc();Y.applyUpdate(persisted,row!.document_state);for(const client of clients)assert.deepEqual(Y.encodeStateVector(client),Y.encodeStateVector(room.doc));assert.equal(persisted.getXmlFragment("default").toString(),room.doc.getXmlFragment("default").toString());
 const deadlineAfter=databaseDiagnostics?.().deadlines,deadlineStatements=deadlineAfter?(deadlineAfter.statements-(deadlineBefore?.statements||0))-(deadlineAfter.operations-(deadlineBefore?.operations||0)):0;
 const result={kind:"server-functions-with-in-process-recipients",collaborators,encodedInitialBytes:state.length,delayMs:delay,sweepMs:quantiles(sweepMs),editProcessingMs:quantiles(editMs),recipientObservationMs:quantiles(recipientMs),durabilityFenceMs:quantiles(ackMs),serializationMs:quantiles(encodeMs),previewMs:quantiles(previewMs),...counts,extraDeadlineStatements:deadlineStatements,totalSqlStatements:counts.queries+deadlineStatements,rawSamples:{sweepMs,editMs,recipientMs,ackMs,encodeMs,previewMs},messages,broadcastBytes,rss:process.memoryUsage().rss,heapUsed:process.memoryUsage().heapUsed,converged:true,persistedDecodedEqual:true,editThroughputPerSecond:collaborators*samples/(ackMs.reduce((a,b)=>a+b,0)/1000)};results.push(result);console.log(JSON.stringify(result));
 sockets.forEach(onClose);clients.forEach(c=>c.destroy());persisted.destroy();await room.persist();disposeAllRooms();await db.run("DELETE FROM documents WHERE id=$1",[id]);for(const user of ids)await db.run("DELETE FROM users WHERE id=$1",[user]);
}
async function projections(){for(const cells of [1000,5000,20000]){const d=new Y.Doc(),sheet=new Y.Map(),data=new Y.Map();sheet.set("name","Synthetic");sheet.set("cells",data);d.getArray("sheets").push([sheet]);for(let i=0;i<cells;i++)data.set("A"+(i+1),"value "+i);const a:number[]=[];let text="";for(let i=0;i<samples;i++){const t=performance.now();const s=summarize(d,"sheet");a.push(performance.now()-t);assert.equal(s.count,cells);text=s.text;}results.push({kind:"sheet-preview",cells,encodedBytes:Y.encodeStateAsUpdate(d).length,previewMs:quantiles(a),rawPreviewMs:a,previewSha256:createHash("sha256").update(text).digest("hex"),previewCharacters:text.length});d.destroy();}}
try{for(const [n,size]of [[1,10240],[2,102400],[5,512000],[10,1048576],[10,5242880],[20,102400]])await workload(n,size);await projections();mkdirSync(new URL("../../.cache/phase04a/",import.meta.url),{recursive:true});writeFileSync(output,JSON.stringify({samples,limitations:"In-process clients/fakes: excludes network and browser rendering; RSS includes fixtures. Separate real browser/protocol lanes required.",results},null,2));}finally{disposeAllRooms();await closeDatabase();}process.exit(0);
