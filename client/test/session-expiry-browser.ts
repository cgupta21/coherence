/** Production application + isolated loopback PostgreSQL. No production credentials or URLs. */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import * as Y from "yjs";
import { codeEntries, codeText } from "../../server/src/codeWorkspace";
import { documentDatabaseName } from "../src/lib/offlineDrafts";

const app = "http://localhost:4650", api = "http://localhost:4651";
const database = process.env.SESSION_TEST_DATABASE_URL ?? "";
const output = resolve(process.env.SESSION_TEST_EVIDENCE ?? "../.cache/phase02c/session-browser");
const serverDir = resolve("../server");
const secret = randomBytes(32).toString("hex"), suffix = randomBytes(4).toString("hex"), password = randomBytes(16).toString("hex");
const load = createRequire(resolve(serverDir,"package.json"));
type Sql = { connect(): Promise<void>; end(): Promise<void>; query(sql: string,args?: unknown[]): Promise<{ rows: Record<string,unknown>[] }> };
const { Client } = load("pg") as { Client: new (options: { connectionString: string }) => Sql };
const pause = (ms=100) => new Promise(resolve=>setTimeout(resolve,ms));
async function until(check:()=>Promise<boolean>, name:string, timeout=30_000) {
  const end = Date.now()+timeout;
  while (Date.now()<end) { if (await check()) return; await pause(); }
  throw new Error("Timed out: "+name);
}
const rich = (page:Page) => page.locator(".tiptap");
async function appendRich(page:Page, marker:string) {
  await rich(page).click();
  await rich(page).press("Control+End");
  await page.keyboard.insertText(marker);
}
const synced = (page:Page) => page.getByTitle("Synced",{exact:true}).waitFor({timeout:30_000});
async function request(context:BrowserContext,path:string,data?:unknown) {
  const res = await context.request.fetch(app+path,{method:data?"POST":"GET",data,headers:{Origin:app}});
  assert.equal(res.status(),200,path+" status"); return res.json();
}
async function open(page:Page,title:string,code=false) {
  await page.goto(app+"/app");
  await page.getByRole("heading",{name:title,exact:true}).click();
  await page.locator(code?".cm-content":".tiptap").waitFor(); await synced(page);
}
async function login(page:Page,email:string) {
  // End any valid current account before opening a form that skips validated sessions.
  await page.context().request.post(app+"/api/auth/logout",{headers:{Origin:app}});
  await page.goto(app+"/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button",{name:"Sign In to Workspace"}).click();
  await page.waitForURL("**/app");
}
async function reauthenticate(page:Page,email:string) {
  await page.getByRole("button",{name:"Sign in to sync",exact:true}).click();
  await page.waitForURL("**/login?expired=1");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button",{name:"Sign In to Workspace"}).click();
  await page.waitForURL("**/app");
}
async function shortSession(context:BrowserContext,userId:string,version:number,ttl=5) {
  const exp=Math.floor(Date.now()/1000)+ttl;
  const h=Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url");
  const p=Buffer.from(JSON.stringify({sub:userId,tv:version,exp})).toString("base64url");
  const value=`${h}.${p}.${createHmac("sha256",secret).update(`${h}.${p}`).digest("base64url")}`;
  await context.addCookies([{name:"coherence_token",value,url:app,httpOnly:true,sameSite:"Lax"}]);
  return exp*1000;
}
async function events(page:Page) {
  return page.evaluate(()=> (window as unknown as { sessionEvents: {type:string;code?:number;at:number}[] }).sessionEvents);
}
async function main() {
  const target=new URL(database);
  assert.equal(target.protocol,"postgresql:"); assert.equal(target.hostname,"127.0.0.1"); assert.match(target.pathname,/^\/coherence_phase02c_[a-z0-9_]+$/);
  await mkdir(output,{recursive:true});
  const db=new Client({connectionString:database});
  let backend:ChildProcess|undefined;
  async function start() {
    backend=spawn("bun",["--no-env-file","src/index.ts"],{cwd:serverDir,windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,NODE_ENV:"development",DATABASE_URL:database,TEST_DATABASE_URL:"",PG_SESSION_URL:"",JWT_SECRET:secret,CLIENT_ORIGIN:app,PORT:"4651",AUTH_RATE_LIMIT_MAX:"1000"}});
    await until(async()=> { if (backend?.exitCode!=null) throw new Error("local backend exited"); try{return(await fetch(api+"/health")).ok;}catch{return false;} },"backend readiness");
  }
  async function stop() {
    if (!backend || backend.exitCode!=null) return;
    backend.kill(); await new Promise<void>(r=>backend!.once("exit",()=>r())); backend=undefined;
  }
  const frontend=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","4650"],{windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,API_PROXY_TARGET:api,NEXT_PUBLIC_WS_URL:"ws://localhost:4651/ws",NEXT_TELEMETRY_DISABLED:"1"}});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH||["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync)});
  const contexts:BrowserContext[]=[];
  const checks: {name:string;evidence?:unknown}[]=[];
  const pass=(name:string,evidence?:unknown)=>{checks.push({name,evidence});console.log("PASS "+name+(evidence?" "+JSON.stringify(evidence):""));};
  async function context() {
    const ctx=await browser.newContext({serviceWorkers:"allow",viewport:{width:1460,height:900}});contexts.push(ctx);
    await ctx.addInitScript(()=>{
      const state=window as unknown as {sessionEvents:{type:string;code?:number;at:number}[]}; state.sessionEvents=[];
      const Original=window.WebSocket;
      window.WebSocket=class extends Original {
        constructor(url:string|URL,protocols?:string|string[]) {
          super(url,protocols);
          this.addEventListener("open",()=>state.sessionEvents.push({type:"open",at:Date.now()}));
          this.addEventListener("close",e=>state.sessionEvents.push({type:"close",code:e.code,at:Date.now()}));
          this.addEventListener("message",()=>state.sessionEvents.push({type:"message",at:Date.now()}));
        }
      };
    });
    return ctx;
  }
  async function stored(id:string,markers:string[],absent:string[]=[],fileId?:string) {
    let evidence:unknown;
    await until(async()=>{
      const {rows:[row]}=await db.query("SELECT document_state,content_text FROM documents WHERE id=$1",[id]);
      if (!(row?.document_state instanceof Uint8Array)) return false;
      const doc=new Y.Doc();
      try {
        Y.applyUpdate(doc,row.document_state);
        const text=fileId?codeText(doc,fileId).toString():doc.getXmlFragment("default").toString();
        if (!markers.every(marker=>text.includes(marker)) || absent.some(marker=>text.includes(marker))) return false;
        assert.ok(absent.every(marker=>!String(row.content_text).includes(marker)));
        evidence={bytes:row.document_state.length,markers,absent,...(fileId?{fileId}: {})};return true;
      } finally {doc.destroy();}
    },"independent PostgreSQL state"); return evidence;
  }
  try {
    await db.connect(); await start();
    await until(async()=>{try{return(await fetch(app+"/login")).ok;}catch{return false;}},"production frontend");
    const a=await context(),b=await context();
    const accountA={name:"Session Account A",email:`session-a-${suffix}@example.test`,password};
    const accountB={name:"Session Account B",email:`session-b-${suffix}@example.test`,password};
    const {user:ua}=await request(a,"/api/auth/signup",accountA);
    const {user:ub}=await request(b,"/api/auth/signup",accountB);
    const {doc}=await request(a,"/api/docs",{title:"Session expiry "+suffix,category:"doc"});
    await request(a,`/api/docs/${doc.id}/collaborators`,{email:accountB.email,role:"editor"});
    const pa=await a.newPage(),pb=await b.newPage();
    for (const page of [pa,pb]) {
      page.on("response",res=>{const path=new URL(res.url()).pathname;if(path==="/api/ws-ticket")console.log(JSON.stringify({ticketResponse:res.status()}));});
      page.on("console",message=>{if(message.type()==="error")console.log(JSON.stringify({browserError:message.text().replace(/(?:https?|wss?):\/\/[^\s"']+/g,"[url]")}));});
    }
    await open(pb,doc.title);
    const deadline=await shortSession(a,ua.id,0,7);
    await open(pa,doc.title);
    await appendRich(pa,"PreExpiryMarker"); await synced(pa);
    await stored(doc.id,["PreExpiryMarker"]);
    await pa.getByText("Session expired. Changes stay on this device until you sign in again.",{exact:false}).waitFor({timeout:12_000});
    const lifecycle=await events(pa);
    const expiry=lifecycle.find(e=>e.type==="close"&&e.code===4401);assert.ok(expiry);
    assert.ok(expiry.at>=deadline&&expiry.at-deadline<1500);
    await appendRich(pa,"RetainedExpiredMarker");
    assert.equal(await pa.getByTitle("Synced",{exact:true}).count(),0);
    await pa.screenshot({path:resolve(output,"expired-local-draft.png")});
    await appendRich(pb,"UnaffectedCollaboratorMarker");await synced(pb);
    assert.ok(!(await rich(pa).innerText()).includes("UnaffectedCollaboratorMarker"));
    pass("A/C: natural expiry closes the browser socket; local edit stays pending; unaffected collaborator persists",await stored(doc.id,["PreExpiryMarker","UnaffectedCollaboratorMarker"],["RetainedExpiredMarker"]));
    const afterExpiry=await events(pa);assert.equal(afterExpiry.filter(e=>e.type==="message"&&e.at>=deadline).length,0);
    await pause(750);assert.equal((await events(pa)).filter(e=>e.type==="open").length,1);
    pass("no post-expiry document delivery or credential reconnect loop",{deadlineDeltaMs:expiry.at-deadline,closeCode:expiry.code});

    await login(pa,accountB.email);await open(pa,doc.title);
    assert.ok(!(await rich(pa).innerText()).includes("RetainedExpiredMarker"));
    const names=await pa.evaluate(async()=> (await indexedDB.databases()).map(db=>db.name));
    assert.ok(names.includes(documentDatabaseName(ua.id,doc.id)));assert.ok(names.includes(documentDatabaseName(ub.id,doc.id)));
    await pa.screenshot({path:resolve(output,"other-account-isolated.png")});
    await stored(doc.id,["UnaffectedCollaboratorMarker"],["RetainedExpiredMarker"]);
    await login(pa,accountA.email);await open(pa,doc.title);await synced(pa);
    pass("D: different-account login isolates retained draft; same-account sign-in recovers it",await stored(doc.id,["PreExpiryMarker","RetainedExpiredMarker","UnaffectedCollaboratorMarker"]));
    await pa.screenshot({path:resolve(output,"same-account-recovered.png")});

    const second=await a.newPage();await open(second,doc.title);
    const device=await context();await device.addCookies(await a.cookies());
    const devicePage=await device.newPage();await open(devicePage,doc.title);
    const {ticket}=await request(a,"/api/ws-ticket",{docId:doc.id});
    await request(device,"/api/auth/logout",{});
    for (const page of [pa,second,devicePage]) await page.getByRole("button",{name:"Sign in to sync",exact:true}).waitFor();
    const outcome=await pb.evaluate(({id,ticket})=>new Promise<string>(resolve=>{
      const ws=new WebSocket(`ws://localhost:4651/ws?doc=${id}&ticket=${ticket}`);ws.onopen=()=>{ws.close();resolve("admitted");};ws.onerror=()=>resolve("rejected");
    }),{id:doc.id,ticket});assert.equal(outcome,"rejected");
    pass("B/multiple devices: logout closes all affected tabs and devices and rejects an outstanding ticket",{affectedClients:3,ticket:outcome});
    await reauthenticate(pa,accountA.email);await open(pa,doc.title);
    await synced(second);
    await appendRich(second,"SameAccountTabRecoveryMarker");await synced(second);
    assert.equal(await devicePage.getByRole("button",{name:"Sign in to sync",exact:true}).count(),1);
    pass("same-profile tabs resume after verified sign-in; a separate device keeps its invalid session",await stored(doc.id,["SameAccountTabRecoveryMarker"]));
    await second.close();await devicePage.close();
    await stop();await appendRich(pa,"BackendRestartMarker");await start();await synced(pa);
    pass("backend restart obtains fresh tickets and merges the retained edit",await stored(doc.id,["BackendRestartMarker"]));

    const {doc:code}=await request(a,"/api/docs",{title:"Session code "+suffix,category:"code"});
    await open(pa,code.title,true);
    const {rows:[row]}=await db.query("SELECT document_state FROM documents WHERE id=$1",[code.id]);
    const state=new Y.Doc();Y.applyUpdate(state,row.document_state as Uint8Array);
    const fileId=codeEntries(state).find(e=>e.path==="README.md")!.id;state.destroy();
    const { rows: [generation] } = await db.query("SELECT token_version FROM users WHERE id=$1",[ua.id]);
    await shortSession(a,ua.id,Number(generation.token_version),6);await pa.reload();await open(pa,code.title,true);
    await pa.getByRole("button",{name:"Sign in to sync",exact:true}).waitFor({timeout:10_000});
    await pa.locator(".cm-content").press("End");await pa.keyboard.insertText("CodeExpiryRecoveryMarker");
    assert.equal(await pa.getByTitle("Synced",{exact:true}).count(),0);
    await pa.screenshot({path:resolve(output,"code-expired-local.png")});
    await login(pa,accountA.email);await open(pa,code.title,true);
    pass("E: format 2 reauthentication preserves file identity and recovers the expired draft",await stored(code.id,["CodeExpiryRecoveryMarker"],[],fileId));
    await pa.screenshot({path:resolve(output,"code-recovered.png")});
    const offlineDeadline=await shortSession(a,ua.id,Number(generation.token_version),6);
    await open(pa,doc.title);
    await a.setOffline(true);await pa.evaluate(()=>dispatchEvent(new Event("offline")));
    await until(async()=>Date.now()>=offlineDeadline,"offline issuing-session deadline",10_000);
    await appendRich(pa,"OfflineExpiryMarker");
    assert.equal(await pa.getByTitle("Synced",{exact:true}).count(),0);
    await pa.screenshot({path:resolve(output,"offline-expired-draft.png")});
    await stored(doc.id,["BackendRestartMarker"],["OfflineExpiryMarker"]);
    await a.setOffline(false);await pa.evaluate(()=>dispatchEvent(new Event("online")));
    await pa.getByRole("button",{name:"Sign in to sync",exact:true}).waitFor();
    assert.match(await rich(pa).innerText(),/OfflineExpiryMarker/);
    await login(pa,accountA.email);await open(pa,doc.title);
    pass("offline expiry never claims durability and same-account reauthentication recovers the draft",await stored(doc.id,["OfflineExpiryMarker","BackendRestartMarker"]));
    await writeFile(resolve(output,"evidence.json"),JSON.stringify({checks,lifecycle},null,2));
    console.log(`${checks.length} session browser checkpoints passed; 0 failed; 0 skipped`);
  } catch(error) {
    await writeFile(resolve(output,"failure.json"),JSON.stringify({checks,error:String(error).replaceAll(password,"[redacted]")},null,2));
    for (let i=0;i<contexts.length;i++) {const p=contexts[i].pages()[0];if(p){console.log(JSON.stringify({context:i,events:await events(p).catch(()=>[])}));await p.screenshot({path:resolve(output,`failure-${i}.png`)}).catch(()=>{});}}
    throw error;
  } finally {await browser.close();frontend.kill();await stop();await db.end();}
}
main().catch(error=>{console.error(String(error).replaceAll(password,"[redacted]"));process.exit(1);});
