/* eslint-disable @typescript-eslint/no-explicit-any */
/** Fifteen-minute, ten-context production browser soak with isolated PostgreSQL.
 * Run from client with PERF_DATABASE_URL and PERF_OUTPUT; never reads local .env. */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import { TestProcess, portAvailable, redact } from "./process-support";

const app="http://localhost:4650",api="http://localhost:4651",server=resolve("../server");
const database=process.env.PERF_DATABASE_URL||"",target=new URL(database);
assert.equal(target.hostname,"127.0.0.1");assert.match(target.pathname,/^\/coherence_phase04a_[a-z0-9_]+$/);
const output=resolve(process.env.PERF_OUTPUT||"../.cache/phase04a/soak");mkdirSync(output,{recursive:true});
const seconds=Number(process.env.PERF_SECONDS||900);assert.ok(seconds>=900&&seconds<=1800,"15–30 minute sustained run required");
const load=createRequire(resolve(server,"package.json")),{Client}=load("pg");
const secret=randomBytes(32).toString("hex"),password=randomBytes(18).toString("hex"),suffix=randomBytes(4).toString("hex");
const children:TestProcess[]=[],samples:any[]=[],latencies:any[]=[],checks:string[]=[],markers:string[]=[],errors:string[]=[];
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
let epoch=0;
async function until(check:()=>Promise<boolean>,label:string,limit=40000){const start=Date.now();while(!await check()){children.forEach(c=>c.check());if(Date.now()-start>limit)throw Error("Timed out: "+label);await pause(100);}}
function backend(){epoch++;const p=new TestProcess("Performance backend "+epoch,"bun",["--no-env-file","--preload","./test/performance-preload.ts","src/index.ts"],{cwd:server,env:{...process.env,NODE_ENV:"development",DATABASE_URL:database,TEST_DATABASE_URL:"",PG_SESSION_URL:"",JWT_SECRET:secret,PORT:"4651",CLIENT_ORIGIN:app,AUTH_RATE_LIMIT_MAX:"1000",PERF_METRICS_PATH:resolve(output,"metrics.json")}},[secret,password]);children.push(p);return p;}
async function post(c:BrowserContext,path:string,data:unknown){const r=await c.request.post(app+path,{data,headers:{Origin:app}});assert.equal(r.status(),200,path);return r.json();}
async function rich(p:Page,action:string,value?:any):Promise<any>{return p.locator(".tiptap").evaluate((dom:any,{action,value})=>{const e=dom.editor,p=e.extensionManager.extensions.find((x:any)=>x.name==="collaborationCaret").options.provider;
 if(action==="insert")return e.commands.insertContentAt(1,{type:"text",text:value});
 if(action==="seed")return e.commands.insertContentAt(1,{type:"paragraph",content:[{type:"text",text:"x".repeat(100000)},{type:"hardBreak"}]});
 if(action==="state")return {status:p.status,text:e.getText(),shared:p.doc.getXmlFragment("default").toString(),vector:[...p.doc.store.clients].map(([id,s]:any)=>[id,s.at(-1).id.clock+s.at(-1).length]).sort((a:any,b:any)=>a[0]-b[0]),peers:[...p.awareness.getStates().values()].map((s:any)=>s.user?.id)};
 if(action==="status")return p.status;
 if(action==="offline")return p.setForcedOffline(value);
 if(action==="presence")return p.awareness.setLocalStateField("typing",value);
 throw Error(action);},{action,value});}
async function synced(p:Page){await until(async()=>await rich(p,"status")==="synced","durable browser acknowledgement");}
async function open(p:Page,title:string){await p.goto(app+"/app",{waitUntil:"domcontentloaded"});const consent=p.getByRole("button",{name:/I Accept/});if(await consent.isVisible())await consent.click();await p.getByRole("heading",{name:title,exact:true}).click();await p.locator('.tiptap[contenteditable="true"]').waitFor();await synced(p);}
async function renameCycle(context:BrowserContext,cycle:number){const {doc}=await post(context,"/api/docs",{title:"Rename churn "+cycle+" "+suffix,category:"code"});const p=await context.newPage();try{await p.goto(app+"/app");await p.getByRole("heading",{name:doc.title,exact:true}).click();await p.locator(".cm-content").waitFor();await p.getByTitle("Synced",{exact:true}).waitFor();let path="README.md";for(let n=0;n<3;n++){const row=p.locator(`[data-path="${path}"][data-kind="file"]`);await row.hover();await row.getByTitle("Rename",{exact:true}).click();const input=p.getByPlaceholder("file name (e.g. main.c)");path=`RENAMED${n}.md`;await input.fill(path);await input.press("Enter");await p.getByTitle("Synced",{exact:true}).waitFor();}await post(context,`/api/docs/${doc.id}/snapshots`,{name:"After three renames"});}finally{await p.close();}}
function token(id:string){const h=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url"),b=Buffer.from(JSON.stringify({sub:id,tv:0,exp:Math.floor(Date.now()/1000)+6})).toString("base64url");return h+"."+b+"."+createHmac("sha256",secret).update(h+"."+b).digest("base64url");}
const summary=()=>writeFileSync(resolve(output,"progress.json"),JSON.stringify({epoch,checks,cycles:latencies.length,elapsedSamples:samples.length}));
async function main(){
 await portAvailable(4650);await portAvailable(4651);
 let back=backend();await back.ready(api+"/health","Coherence server listening");
 const front=new TestProcess("Production frontend",process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","4650"],{cwd:process.cwd(),env:{...process.env,API_PROXY_TARGET:api,NEXT_TELEMETRY_DISABLED:"1"}},[secret,password]);children.push(front);await front.ready(app+"/login","Ready in");
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH||["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync)});
 const db=new Client({connectionString:database}),users:{context:BrowserContext;page:Page;id:string;email:string}[]=[];
 const readState=async(id:string)=>{const {rows:[row]}=await db.query("SELECT document_state FROM documents WHERE id=$1",[id]);const d=new Y.Doc();try{Y.applyUpdate(d,row.document_state);return {shared:d.getXmlFragment("default").toString(),bytes:row.document_state.length,vector:[...Y.encodeStateVector(d)]};}finally{d.destroy();}};
 const sample=async()=>{const m=JSON.parse(readFileSync(resolve(output,"metrics.json"),"utf8"));const heaps=await Promise.all(users.map(async u=>{const cdp=await u.context.newCDPSession(u.page);try{return await cdp.send("Runtime.getHeapUsage");}finally{await cdp.detach();}}));samples.push({elapsedMs:Date.now()-start,epoch,...m,browserHeaps:heaps});writeFileSync(resolve(output,"samples.json"),JSON.stringify(samples));};
 let start=Date.now();
 try{
  await db.connect();
  for(let i=0;i<10;i++){const context=await browser.newContext({viewport:{width:1460,height:900},serviceWorkers:"block"}),email=`soak-${suffix}-${i}@example.test`;const {user}=await post(context,"/api/auth/signup",{name:"Performance collaborator "+i,email,password});const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));users.push({context,page,id:user.id,email});}
  const {doc}=await post(users[0].context,"/api/docs",{title:"Performance sustained "+suffix,category:"doc"});
  for(const u of users.slice(1))await post(users[0].context,`/api/docs/${doc.id}/collaborators`,{email:u.email,role:"editor"});
  for(const u of users)await open(u.page,doc.title);
  await rich(users[0].page,"seed");await Promise.all(users.map(u=>synced(u.page)));
  await until(async()=>{const states=await Promise.all(users.map(u=>rich(u.page,"state")));return states.every(s=>new Set(s.peers).size===10);},"ten authenticated presence identities");
  checks.push("ten isolated authenticated browsers and presence");
  start=Date.now();let cycle=0;
  while(Date.now()-start<seconds*1000){const begin=Date.now(),batch=users.map((_,i)=>` M${cycle}U${i}End `);markers.push(...batch);
   await Promise.all(users.map((u,i)=>rich(u.page,"insert",batch[i])));
   await until(async()=>{const state=await rich(users[(cycle+1)%10].page,"state");return batch.every(m=>state.text.includes(m));},"recipient observes all burst edits");const recipientMs=Date.now()-begin;
   await Promise.all(users.map(u=>synced(u.page)));const ackMs=Date.now()-begin;
   const sql=await readState(doc.id);assert.ok(batch.every(m=>sql.shared.includes(m)));latencies.push({cycle,recipientMs,durableAckMs:ackMs,postgresVerifiedByMs:Date.now()-begin});
   await rich(users[cycle%10].page,"presence",cycle%2===0);
   if(cycle%6===0){const u=users[(cycle/6)%10|0];await rich(u.page,"offline",true);const marker=` Offline${cycle}End `;markers.push(marker);await rich(u.page,"insert",marker);assert.notEqual(await rich(u.page,"status"),"synced");await rich(u.page,"offline",false);await synced(u.page);}
   if(cycle%12===0){const owner=users[0],{doc:aux}=await post(owner.context,"/api/docs",{title:`Churn ${cycle} ${suffix}`,category:"doc"});const tab=await owner.context.newPage();await open(tab,aux.title);await rich(tab,"insert","Disposable lifecycle marker");await synced(tab);await post(owner.context,`/api/docs/${aux.id}/snapshots`,{name:"Lifecycle snapshot"});await tab.close();await open(owner.page,aux.title);await open(owner.page,doc.title);checks.push("churn/switch/snapshot "+cycle);}
   if(cycle%24===0){await renameCycle(users[0].context,cycle);checks.push("three stable-identity file renames and snapshot "+cycle);}
   if(cycle===24){const u=users[8];await post(u.context,"/api/auth/logout",{});await post(u.context,"/api/auth/login",{email:u.email,password});await open(u.page,doc.title);checks.push("logout/login during sustained editing");}
   if(cycle===36){const u=users[9];await u.context.addCookies([{name:"coherence_token",value:token(u.id),url:app,httpOnly:true,sameSite:"Lax"}]);await open(u.page,doc.title);await pause(6500);await until(async()=>await rich(u.page,"status")==="auth-required","independent browser JWT expiry");const marker=" ExpiryLocalDraftEnd ";await rich(u.page,"insert",marker);assert.ok(!(await readState(doc.id)).shared.includes(marker));await post(u.context,"/api/auth/login",{email:u.email,password});await open(u.page,doc.title);markers.push(marker);await synced(u.page);checks.push("expiry rejects edits then IndexedDB draft recovers after explicit login");}
   if(cycle===60){await Promise.all(users.map(u=>synced(u.page)));await back.stop();for(let i=0;i<10;i++){const marker=` Restart${i}End `;markers.push(marker);await rich(users[i].page,"insert",marker);}back=backend();await back.ready(api+"/health","Coherence server listening");await Promise.all(users.map(u=>synced(u.page)));checks.push("acknowledged state and ten downtime drafts survive backend restart");}
   if(cycle%6===0)await sample();cycle++;summary();if(cycle%6===0)console.log("Sustained cycle",cycle,"elapsed",Math.round((Date.now()-start)/1000));await pause(Math.max(0,5000-(Date.now()-begin)));
  }
  await Promise.all(users.map(u=>synced(u.page)));const states=await Promise.all(users.map(u=>rich(u.page,"state")));for(const s of states){assert.deepEqual(s.vector,states[0].vector);assert.equal(s.shared,states[0].shared);assert.ok(markers.every(m=>s.shared.includes(m)));}
  const persisted=await readState(doc.id);assert.equal(persisted.shared,states[0].shared);assert.ok(markers.every(m=>persisted.shared.includes(m)));checks.push("all final browser models and independently decoded PostgreSQL state equal; all expected markers retained");
  await sample();for(const u of users)await u.context.close();await pause(35000);const cleanup=JSON.parse(readFileSync(resolve(output,"metrics.json"),"utf8"));assert.equal(cleanup.sync.rooms,0);assert.equal(cleanup.sync.connections,0);assert.equal(cleanup.sync.pendingFences,0);checks.push("zero live rooms, document sockets and save fences after disposal grace");assert.deepEqual(errors,[]);
  writeFileSync(resolve(output,"result.json"),JSON.stringify({complete:true,seconds:(Date.now()-start)/1000,browser:browser.version(),contexts:10,cycles:latencies.length,markers:markers.length,encodedBytes:persisted.bytes,checks,latencies,samples,cleanup,errors},null,2));console.log("PASS sustained ten-browser PostgreSQL lifecycle");
 }catch(error){writeFileSync(resolve(output,"failure.json"),JSON.stringify({error:redact(String(error),[secret,password]),checks,cycles:latencies.length,errors,processes:children.map(c=>c.diagnostic())},null,2));throw error;}
 finally{await browser.close();await db.end();}
}
void main().catch(e=>{console.error(redact(String(e),[secret,password]));process.exitCode=1;}).finally(async()=>{const stopped=await Promise.allSettled(children.map(c=>c.stop()));writeFileSync(resolve(output,"processes.json"),JSON.stringify(children.map(c=>c.diagnostic()),null,2));if(stopped.some(s=>s.status==="rejected"))process.exitCode=1;});
