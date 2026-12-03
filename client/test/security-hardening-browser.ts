/* eslint-disable @typescript-eslint/no-explicit-any */
/** Enforced production CSP and Awareness, real Chromium and loopback PostgreSQL. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { codeEntries, codeText } from "../../server/src/codeWorkspace";
import { readPlain } from "../src/lib/sheet/xlsx";
import { readDeck } from "../src/lib/slides/model";

const app="http://localhost:4650",api="http://localhost:4651",server=resolve("../server");
const database=process.env.SECURITY_TEST_DATABASE_URL??"",output=resolve(process.env.SECURITY_TEST_EVIDENCE??"../.cache/phase03b/browser");
const load=createRequire(resolve(server,"package.json"));
const {Client}=load("pg") as {Client:new (options:{connectionString:string})=>any};
const suffix=randomBytes(4).toString("hex"),password=randomBytes(18).toString("hex");
const pause=(ms=100)=>new Promise(r=>setTimeout(r,ms));
async function until(check:()=>Promise<boolean>,label:string){for(let i=0;i<300;i++){if(await check())return;await pause();}throw Error("Timed out: "+label);}
const synced=(p:Page)=>p.getByTitle("Synced",{exact:true}).waitFor({timeout:30_000});
async function post(c:BrowserContext,path:string,data:unknown){const r=await c.request.post(app+path,{data,headers:{Origin:app}});assert.equal(r.status(),200,path);return r.json();}
async function open(p:Page,title:string){await p.goto(app+"/app");const consent=p.getByRole("button",{name:/I Accept/});if(await consent.isVisible())await consent.click();await p.getByRole("heading",{name:title,exact:true}).click();await synced(p);}
async function rich(p:Page,action:string,value?:any){return p.locator(".tiptap").evaluate((dom:any,{action,value})=>{const e=dom.editor,p=e.extensionManager.extensions.find((x:any)=>x.name==="collaborationCaret").options.provider;
 if(action==="peers")return [...p.awareness.getStates()].map(([id,state]:any)=>({id,state}));
 if(action==="identity")return {id:p.doc.clientID,clock:p.awareness.meta.get(p.doc.clientID).clock};
 if(action==="send"){for(const bytes of value)p.ws.send(new Uint8Array(bytes));return;}
 if(action==="away"){p.awareness.setLocalStateField("away",value);p.awareness.setLocalStateField("away",value);return;}
 if(action==="append"){return e.commands.insertContentAt(e.state.doc.content.size-1,value);}
 if(action==="text")return e.getText();
 if(action==="presence")return p.awareness.setLocalStateField("typing",value);
 throw Error(action);},{action,value});}
function frame(id:number,clock:number,state:unknown){const inner=encoding.createEncoder();encoding.writeVarUint(inner,1);encoding.writeVarUint(inner,id);encoding.writeVarUint(inner,clock);encoding.writeVarString(inner,JSON.stringify(state));const e=encoding.createEncoder();encoding.writeVarUint(e,1);encoding.writeVarUint8Array(e,encoding.toUint8Array(inner));return [...encoding.toUint8Array(e)];}

async function main(){
 const target=new URL(database);assert.equal(target.protocol,"postgresql:");assert.equal(target.hostname,"127.0.0.1");assert.match(target.pathname,/^\/coherence_phase03b_[a-z0-9_]+$/);
 await mkdir(output,{recursive:true});
 const backend=spawn("bun",["--no-env-file","src/index.ts"],{cwd:server,windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,NODE_ENV:"development",DATABASE_URL:database,TEST_DATABASE_URL:"",PG_SESSION_URL:"",JWT_SECRET:randomBytes(32).toString("hex"),CLIENT_ORIGIN:app,PORT:"4651",AUTH_RATE_LIMIT_MAX:"1000"}});
 const frontend=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","4650"],{windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,API_PROXY_TARGET:api,NEXT_TELEMETRY_DISABLED:"1"}});
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH||["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync)});
 const db=new Client({connectionString:database}),users:{context:BrowserContext;page:Page;id:string;name:string;email:string}[]=[],checks:any[]=[],errors:string[]=[];
 const pass=(name:string,evidence?:unknown)=>{checks.push({name,evidence});console.log("PASS "+name);};
 async function sqlState(id:string,markers:string[],category="doc"){let evidence:any;await until(async()=>{const {rows:[row]}=await db.query("SELECT document_state,content_text FROM documents WHERE id=$1",[id]);if(!(row?.document_state instanceof Uint8Array))return false;const doc=new Y.Doc();Y.applyUpdate(doc,row.document_state);try{const decoded=category==="sheet"?JSON.stringify(readPlain(doc)):category==="slides"?JSON.stringify(readDeck(doc)):category==="code"?codeEntries(doc).filter(e=>e.kind==="text").map(e=>codeText(doc,e.id).toString()).join("\n"):doc.getXmlFragment("default").toString();if(!markers.every(m=>decoded.includes(m)))return false;assert.ok(markers.every(m=>String(row.content_text).includes(m)));evidence={bytes:row.document_state.length,markers,decoded:true};return true;}finally{doc.destroy();}},"independent decoded SQL markers");return evidence;}
 try{
  await db.connect();await until(async()=>{try{return(await fetch(api+"/health")).ok&&(await fetch(app+"/login")).ok;}catch{return false;}},"production readiness");
  const response=await fetch(app+"/login"),csp=response.headers.get("content-security-policy")!;assert.ok(!csp.includes("unsafe-eval"));assert.ok(csp.includes("script-src-attr 'none'"));assert.ok(csp.includes("object-src 'none'"));assert.equal(response.headers.get("content-security-policy-report-only"),null);
  for(let i=0;i<10;i++){const context=await browser.newContext({viewport:{width:1460,height:900},serviceWorkers:"allow"});await context.addInitScript(()=>{(window as any).securityViolations=[];document.addEventListener("securitypolicyviolation",e=>(window as any).securityViolations.push({directive:e.effectiveDirective,blocked:e.blockedURI,disposition:e.disposition}));});const page=await context.newPage();page.on("pageerror",e=>errors.push(e.message));const email=`security-${suffix}-${i}@example.test`,name=`Security collaborator ${i}`;const {user}=await post(context,"/api/auth/signup",{name,email,password});users.push({context,page,id:user.id,name,email});}
  const owner=users[0],other=users[1],docs:any[]=[];
  for(const category of ["doc","note","code","sheet","slides"]){const {doc}=await post(owner.context,"/api/docs",{title:`Security ${category} ${suffix}`,category});docs.push(doc);await post(owner.context,`/api/docs/${doc.id}/collaborators`,{email:other.email,role:"editor"});}
  const shared=docs[0];for(const user of users.slice(2))await post(owner.context,`/api/docs/${shared.id}/collaborators`,{email:user.email,role:"editor"});
  for(const user of users)await open(user.page,shared.title);
  await until(async()=>{const peers=await rich(other.page,"peers");return peers.length===10;},"ten production Awareness participants");
  const identities=await rich(other.page,"peers");assert.equal(new Set(identities.map((x:any)=>x.state.user.id)).size,10);for(const peer of identities){assert.ok(users.some(u=>u.id===peer.state.user.id&&u.name===peer.state.user.name));assert.match(peer.state.user.color,/^#[0-9a-f]{6}$/);}
  const markers=users.map((_,i)=>`CSPTenMarker${i}End`);await Promise.all(users.map((u,i)=>rich(u.page,"append"," "+markers[i]+" ")));for(const u of users)await synced(u.page);
  const tenSql=await sqlState(shared.id,markers);pass("ten production collaborators retain authenticated identities, presence and durable edits",tenSql);
  const own=await rich(owner.page,"identity");const malformed={user:{id:"spoof",name:"spoof",color:"url(example)"},cursor:{anchor:1,head:{tname:[],item:{client:"bad",clock:-1}}},sheetRange:{r1:-1},unknown:{nested:["drop"]},constructor:{prototype:{polluted:true}}};
  await rich(owner.page,"send",[frame(own.id,own.clock+1,malformed)]);
  await until(async()=>{const peer=(await rich(other.page,"peers")).find((p:any)=>p.id===own.id)?.state;return peer?.user.id===owner.id&&peer.cursor===null&&!Object.hasOwn(peer,"unknown")&&!Object.hasOwn(peer,"sheetRange");},"malformed Awareness normalized at recipient");
  await rich(owner.page,"away",true);await until(async()=>!!(await rich(other.page,"peers")).find((p:any)=>p.id===own.id)?.state.away,"Away transition");await rich(owner.page,"away",false);
  const state=await rich(owner.page,"identity");await rich(owner.page,"send",Array.from({length:200},()=>frame(state.id,state.clock+1,{typing:true})));
  await rich(owner.page,"append"," RateLimitedDurableMarker ");await synced(owner.page);await sqlState(shared.id,["RateLimitedDurableMarker"]);await other.page.locator(".tiptap").click();await other.page.locator(".tiptap").press("Control+End");await other.page.keyboard.insertText(" ResponsiveRecipientMarker ");await synced(other.page);await sqlState(shared.id,["ResponsiveRecipientMarker"]);
  pass("malformed Awareness is normalized and a bounded flood leaves recipient editing and SQL durability responsive");
  const tab=await owner.context.newPage();await open(tab,shared.title);const tabId=await rich(tab,"identity");const victim=await rich(other.page,"identity");await rich(tab,"send",[frame(victim.id,100000,{})]);await tab.getByText(/access|connection|offline|reconnect/i).first().isVisible().catch(()=>false);await until(async()=>!(await rich(other.page,"peers")).some((p:any)=>p.id===tabId.id),"spoofing tab removed");assert.ok((await rich(other.page,"peers")).some((p:any)=>p.id===victim.id));await tab.close();pass("a second tab cannot hijack another participant's Awareness ID");
  await owner.page.screenshot({path:resolve(output,"ten-collaborators.png")});
  // Same enforced policy, actual native inputs across the remaining four editors.
  for(const doc of docs.slice(1)){await open(owner.page,doc.title);await open(other.page,doc.title);const marker=`FiveEditor${doc.category}Marker`;
   if(doc.category==="note"){await rich(owner.page,"append",marker);}
   if(doc.category==="code"){const edit=owner.page.locator(".cm-content");await edit.click();await edit.press("Control+End");await owner.page.keyboard.insertText("\n"+marker);}
   if(doc.category==="sheet"){const formula=owner.page.getByRole("textbox",{name:"Formula bar",exact:true});await formula.fill(marker);await formula.press("Enter");}
   if(doc.category==="slides"){await owner.page.getByRole("button",{name:"Add text box",exact:true}).click();const text=owner.page.getByRole("textbox",{name:"Edit text",exact:true});await text.fill(marker);await text.press("Escape");}
   await synced(owner.page);await until(async()=>(await other.page.locator("body").innerText()).includes(marker),"authorized recipient renders "+doc.category+" edit");await sqlState(doc.id,[marker],doc.category);await owner.page.screenshot({path:resolve(output,doc.category+".png")});
  }
  pass("all five editors hydrate, navigate, collaborate and persist markers under enforced CSP");
  const ordinary=[];for(const u of users){const violations=await u.page.evaluate(()=>(window as any).securityViolations);ordinary.push(...violations);}assert.deepEqual(ordinary,[]);assert.deepEqual(errors,[]);pass("ordinary production editor operations produce no CSP violations or uncaught browser exceptions",{violations:ordinary,errors});
  // A controlled response fixture tests parser execution, not privileged DevTools eval.
  const probe=await owner.context.newPage();await probe.addInitScript(()=>{(window as any).violations=[];document.addEventListener("securitypolicyviolation",e=>(window as any).violations.push({directive:e.effectiveDirective,blocked:e.blockedURI,disposition:e.disposition}));});
  await probe.route("**/phase03b1-eval-fixture.js",route=>route.fulfill({status:200,contentType:"text/javascript",body:'window.evalAttempted=true;try{Function("window.evalProbe=true")()}catch{window.evalProbe=false}'}));
  await probe.route("**/terms-of-service?security-probe=1",async route=>{const r=await route.fetch();const html=await r.text();await route.fulfill({response:r,body:html.replace("</head>",'<script src="/phase03b1-eval-fixture.js"></script><script>window.inlineProbe=true</script></head>')});});await probe.goto(app+"/terms-of-service?security-probe=1");
  await probe.evaluate(()=>{const button=document.createElement("button");button.setAttribute("onclick","window.handlerProbe=true");document.body.append(button);button.click();const script=document.createElement("script");script.src="data:text/javascript,window.externalProbe=true";document.head.append(script);const workerUrl=URL.createObjectURL(new Blob(["postMessage(1)"],{type:"text/javascript"}));try{new Worker(workerUrl).onerror=()=>{};}catch{}finally{URL.revokeObjectURL(workerUrl);}});await pause(500);
  const enforcement=await probe.evaluate(()=>({inline:!!(window as any).inlineProbe,evalAttempted:!!(window as any).evalAttempted,eval:!!(window as any).evalProbe,handler:!!(window as any).handlerProbe,external:!!(window as any).externalProbe,violations:(window as any).violations}));assert.equal(enforcement.inline,false);assert.equal(enforcement.evalAttempted,true);assert.equal(enforcement.eval,false);assert.equal(enforcement.handler,false);assert.equal(enforcement.external,false);assert.ok(enforcement.violations.some((v:any)=>v.directive==="worker-src"));assert.ok(enforcement.violations.some((v:any)=>v.directive==="script-src-elem"));pass("production blocks unauthorized inline scripts, attempted eval, handlers, unauthorized external scripts and blob workers",enforcement);await probe.close();
  await writeFile(resolve(output,"evidence.json"),JSON.stringify({headers:{csp,publicShell:response.headers.get("x-coherence-public-shell")},checks,ordinaryViolations:ordinary,errors},null,2));
  console.log(`${checks.length} security browser checkpoints passed; 0 failed; 0 skipped`);
 }catch(error){await writeFile(resolve(output,"failure.json"),JSON.stringify({checks,error:String(error).replaceAll(password,"[synthetic password]"),errors},null,2));throw error;}
 finally{await browser.close();backend.kill();frontend.kill();await db.end();}
}
void main().catch(error=>{console.error(String(error).replaceAll(password,"[synthetic password]"));process.exitCode=1;});
