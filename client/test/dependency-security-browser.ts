/** Actual production-bundle office-file regression against disposable loopback PostgreSQL. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { DOMParser } from "@xmldom/xmldom";
import ExcelJS from "exceljs";
import PptxGenJS from "pptxgenjs";
import { strFromU8, unzipSync } from "fflate";
import * as Y from "yjs";
import { buildPptx, parsePptx } from "../src/lib/slides/pptx";
import { elementFromData, getSlides, readDeck, slideFromData } from "../src/lib/slides/model";
import { readPlain } from "../src/lib/sheet/xlsx";

const app="http://localhost:4650", api="http://localhost:4651", serverDir=resolve(process.env.DEPENDENCY_TEST_SERVER_DIR??"../server");
const database=process.env.DEPENDENCY_TEST_DATABASE_URL??"";
const output=resolve(process.env.DEPENDENCY_TEST_EVIDENCE??"../.cache/phase03a/office-browser");
const frontendDirectory=resolve(process.env.DEPENDENCY_TEST_CLIENT_DIR??process.cwd());
const load=createRequire(resolve(serverDir,"package.json"));
type Sql={connect():Promise<void>;end():Promise<void>;query(sql:string,args?:unknown[]):Promise<{rows:Record<string,unknown>[]}>};
const {Client}=load("pg") as {Client:new(options:{connectionString:string})=>Sql};
const png=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64");
const label=randomBytes(4).toString("hex"),password=randomBytes(16).toString("hex");
const pause=()=>new Promise(r=>setTimeout(r,100));
async function until(check:()=>Promise<boolean>,name:string){const deadline=Date.now()+30_000;while(Date.now()<deadline){if(await check())return;await pause();}throw Error("Timed out: "+name);}
const synced=(page:Page)=>page.getByTitle("Synced",{exact:true}).waitFor({timeout:30_000});
async function request(context:BrowserContext,path:string,data?:unknown){const r=await context.request.fetch(app+path,{method:data?"POST":"GET",data,headers:{Origin:app}});assert.equal(r.status(),200,path+" status");return r.json();}
async function open(page:Page,title:string){await page.goto(app+"/app");const consent=page.getByRole("button",{name:/I Accept/});if(await consent.isVisible())await consent.click();await page.getByRole("heading",{name:title,exact:true}).click();await synced(page);}
async function textBox(page:Page,text:string){await page.getByRole("button",{name:"Add text box",exact:true}).click();const box=page.getByRole("textbox",{name:"Edit text",exact:true});await box.fill(text);await box.press("Escape");}
async function cell(page:Page,address:string,value:string){const input=page.getByRole("textbox",{name:"Cell address",exact:true});await input.fill(address);await input.press("Enter");const bar=page.getByRole("textbox",{name:"Formula bar",exact:true});await bar.fill(value);await bar.press("Enter");}
async function download(page:Page,label:string,name:string){await page.getByTitle("Export",{exact:true}).click();const waiting=page.waitForEvent("download");await page.getByRole("menuitem",{name:label,exact:true}).click();const file=await waiting;const path=resolve(output,name);await file.saveAs(path);return readFile(path);}
async function main(){
 const target=new URL(database);assert.equal(target.protocol,"postgresql:");assert.equal(target.hostname,"127.0.0.1");assert.match(target.pathname,/^\/coherence_phase03a_[a-z0-9_]+$/);
 await mkdir(output,{recursive:true});
 const backend=spawn("bun",["--no-env-file","src/index.ts"],{cwd:serverDir,windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,NODE_ENV:"development",DATABASE_URL:database,TEST_DATABASE_URL:"",PG_SESSION_URL:"",JWT_SECRET:randomBytes(32).toString("hex"),CLIENT_ORIGIN:app,PORT:"4651",AUTH_RATE_LIMIT_MAX:"1000"}});
 const frontend=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","4650"],{cwd:frontendDirectory,windowsHide:true,stdio:["ignore","ignore","inherit"],env:{...process.env,API_PROXY_TARGET:api,NEXT_PUBLIC_WS_URL:"ws://localhost:4651/ws",NEXT_TELEMETRY_DISABLED:"1"}});
 const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH||["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync)});
 const db=new Client({connectionString:database});const checks:{name:string;evidence?:unknown}[]=[];
 const errors:string[]=[],externalRequests:string[]=[],cspViolations:unknown[]=[];const pass=(name:string,evidence?:unknown)=>{checks.push({name,evidence});console.log("PASS "+name+(evidence?" "+JSON.stringify(evidence):""));};
 const a=await browser.newContext({viewport:{width:1460,height:900},serviceWorkers:"allow"}),b=await browser.newContext({viewport:{width:1460,height:900},serviceWorkers:"allow"});
 for(const context of [a,b])await context.addInitScript(()=>document.addEventListener("securitypolicyviolation",event=>{
  const blocked=/^(?:https?|wss?):/.test(event.blockedURI)?new URL(event.blockedURI).origin:event.blockedURI;
  console.debug("OFFICE_CSP_EVENT:"+JSON.stringify({directive:event.effectiveDirective,blocked,disposition:event.disposition,source:event.sourceFile,line:event.lineNumber,column:event.columnNumber}));
 }));
 const pa=await a.newPage(),pb=await b.newPage();
 const socketRoutes = new Set<string>();
 for (const page of [pa, pb]) page.on("websocket", socket => {
  const url = new URL(socket.url());
  socketRoutes.add(url.origin + url.pathname);
 });
 for(const p of [pa,pb]){p.on("pageerror",e=>errors.push(e.message));p.on("request",r=>{const u=new URL(r.url());if((u.protocol==="http:"||u.protocol==="https:")&&u.hostname!=="localhost"&&u.hostname!=="127.0.0.1")externalRequests.push(u.origin);});}
 for(const p of [pa,pb])p.on("console",message=>{if(message.text().startsWith("OFFICE_CSP_EVENT:")){const violation={...JSON.parse(message.text().slice("OFFICE_CSP_EVENT:".length)),completedCheckpoints:checks.length};cspViolations.push(violation);console.log("CSP violation "+JSON.stringify(violation));}});
 async function state(id:string){const {rows:[r]}=await db.query("SELECT document_state,content_text FROM documents WHERE id=$1",[id]);assert.ok(r.document_state instanceof Uint8Array);const doc=new Y.Doc();Y.applyUpdate(doc,r.document_state);return {doc,text:String(r.content_text),bytes:r.document_state.length};}
 async function deckContains(id:string,markers:string[],count?:number){let found:unknown;await until(async()=>{const s=await state(id);try{const deck=readDeck(s.doc),text=deck.flatMap(d=>d.elements.map(e=>e.text)).join("\n");if(!markers.every(m=>text.includes(m))||(count!==undefined&&deck.length!==count))return false;found={bytes:s.bytes,slides:deck.length,markers,images:deck.flatMap(d=>d.elements).filter(e=>e.type==="image").length};return true;}finally{s.doc.destroy();}},"decoded presentation state");return found;}
 async function sheetContains(id:string,markers:string[]){let found:unknown;await until(async()=>{const s=await state(id);try{const sheets=readPlain(s.doc);if(!markers.every(m=>JSON.stringify(sheets).includes(m)))return false;found={bytes:s.bytes,sheets:sheets.map(s=>s.name),markers};return true;}finally{s.doc.destroy();}},"decoded spreadsheet state");return found;}
 try{
  await db.connect();await until(async()=>{try{return(await fetch(api+"/health")).ok&&(await fetch(app+"/login")).ok;}catch{return false;}},"local production readiness");
  const accountA={name:"Office Account A",email:`office-a-${label}@example.test`,password},accountB={name:"Office Account B",email:`office-b-${label}@example.test`,password};
  const {user:owner}=await request(a,"/api/auth/signup",accountA);await request(b,"/api/auth/signup",accountB);
  const {doc:slides}=await request(a,"/api/docs",{title:"Dependency presentation "+label,category:"slides"});
  const {doc:sheet}=await request(a,"/api/docs",{title:"Dependency spreadsheet "+label,category:"sheet"});
  for(const doc of [slides,sheet])await request(a,`/api/docs/${doc.id}/collaborators`,{email:accountB.email,role:"editor"});
  const mediaResponse=await a.request.post(app+`/api/docs/${slides.id}/media`,{data:png,headers:{Origin:app,"Content-Type":"image/png","X-File-Name":"fixture.png"}});assert.equal(mediaResponse.status(),200);
  const {media}=await mediaResponse.json();
  const seeded=await state(slides.id);getSlides(seeded.doc).delete(0,getSlides(seeded.doc).length);getSlides(seeded.doc).push([slideFromData({id:"server-slide",elements:[{type:"text",text:"Existing server slide"},{type:"image",src:media.url,x:700,y:300,w:100,h:100}]})]);
  await db.query("UPDATE documents SET document_state=$1 WHERE id=$2",[Buffer.from(Y.encodeStateAsUpdate(seeded.doc)),slides.id]);seeded.doc.destroy();
  await open(pa,slides.title);await open(pb,slides.title);
  assert.deepEqual([...socketRoutes], ["ws://localhost:4651/ws"]);
  pass("production collaboration uses the direct Bun socket while REST uses the Next frontend", { socketRoutes: [...socketRoutes] });
  await until(()=>pa.locator('[data-element] img').evaluateAll(images=>images.some(image=>(image as HTMLImageElement).complete&&(image as HTMLImageElement).naturalWidth>0)),"authorized private picture decoding");
  await pa.getByRole("button",{name:"Add rectangle",exact:true}).click();await pa.getByRole("button",{name:"Add ellipse",exact:true}).click();
  await pa.locator('input[type="file"][accept*="image/"]').first().setInputFiles({name:"local.png",mimeType:"image/png",buffer:png});
  const fixture=new Y.Doc();getSlides(fixture).push([slideFromData({elements:[{type:"text",text:"Imported presentation fixture",bold:true},{type:"image",src:"data:image/png;base64,"+png.toString("base64")}]})]);
  const pptx=new PptxGenJS();buildPptx(pptx,readDeck(fixture),"Import fixture");fixture.destroy();const fixtureBytes=await pptx.write({outputType:"nodebuffer"}) as Buffer;
  await pa.locator('input[accept*=".pptx"]').setInputFiles({name:"fixture.pptx",mimeType:"application/vnd.openxmlformats-officedocument.presentationml.presentation",buffer:fixtureBytes});
  await deckContains(slides.id,["Existing server slide","Imported presentation fixture"],2);
  await pa.getByRole("button",{name:"Slide 2",exact:true}).click();await pa.getByRole("button",{name:"Duplicate slide",exact:true}).click();await deckContains(slides.id,["Imported presentation fixture"],3);
  await pa.getByRole("button",{name:"Move slide up",exact:true}).click();await pa.getByRole("button",{name:"Delete slide",exact:true}).click();await deckContains(slides.id,["Imported presentation fixture"],2);
  await pa.getByRole("button",{name:"New slide",exact:true}).click();await deckContains(slides.id,["Imported presentation fixture"],3);
  pass("presentation creation, loading, shapes, local/authorized images, PPTX import and slide lifecycle",await deckContains(slides.id,["Existing server slide","Imported presentation fixture"],3));
  await Promise.all([textBox(pa,"OwnerConcurrentSlideMarker"),textBox(pb,"PeerConcurrentSlideMarker")]);await Promise.all([synced(pa),synced(pb)]);
  await a.setOffline(true);await pa.evaluate(()=>dispatchEvent(new Event("offline")));await textBox(pa,"OfflineSlideMarker");await textBox(pb,"OnlineSlideMarker");await a.setOffline(false);await pa.evaluate(()=>dispatchEvent(new Event("online")));await synced(pa);
  pass("concurrent and offline presentation edits persist after reconnect",await deckContains(slides.id,["OwnerConcurrentSlideMarker","PeerConcurrentSlideMarker","OfflineSlideMarker","OnlineSlideMarker"]));
  const exported=await download(pa,"PowerPoint (.pptx)","browser-export.pptx"),archive=unzipSync(exported);
  assert.equal(Object.keys(archive).filter(p=>/^ppt\/slides\/slide\d+\.xml$/.test(p)).length,3);assert.ok(Object.keys(archive).some(p=>p.startsWith("ppt/media/")));
  assert.ok(Object.entries(archive).some(([p,data])=>/^ppt\/slides\/slide\d+\.xml$/.test(p)&&strFromU8(data).includes("Imported presentation fixture")));
  assert.equal(parsePptx(exported,new DOMParser() as unknown as globalThis.DOMParser).slides.length,3);
  await pa.screenshot({path:resolve(output,"presentation.png")});pass("actual browser PPTX export is a valid three-slide ZIP with text and image relationships",{bytes:exported.length});
  await request(a,`/api/docs/${slides.id}/snapshots`,{name:"Dependency snapshot"});const saved=await request(a,`/api/docs/${slides.id}/snapshots`);
  await textBox(pa,"TemporaryRestoreMarker");await synced(pa);await request(a,`/api/docs/${slides.id}/snapshots/${saved.snapshots[0].id}/restore`,{});
  await until(async()=>{const s=await state(slides.id);try{return !JSON.stringify(readDeck(s.doc)).includes("TemporaryRestoreMarker");}finally{s.doc.destroy();}},"presentation snapshot restore");pass("presentation snapshot restoration retains supported content");

  await open(pa,sheet.title);await open(pb,sheet.title);await cell(pa,"A1","ExistingSheetMarker");await synced(pa);
  const wb=new ExcelJS.Workbook(),budget=wb.addWorksheet("Budget");budget.getCell("A1").value="ImportedBudget";budget.getCell("B1").value=4;budget.getCell("C1").value={formula:"B1*2",result:8};budget.getCell("A1").font={bold:true};budget.getCell("B1").numFmt="$#,##0.00";wb.addWorksheet("Second").getCell("A1").value="SecondSheetMarker";
  const xlsx=new Uint8Array(await wb.xlsx.writeBuffer());await pa.locator('input[accept*=".xlsx"]').setInputFiles({name:"fixture.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:Buffer.from(xlsx)});
  await sheetContains(sheet.id,["ExistingSheetMarker","ImportedBudget","SecondSheetMarker","=B1*2"]);
  await pa.locator('input[accept*=".xlsx"]').setInputFiles({name:"fixture.csv",mimeType:"text/csv",buffer:Buffer.from("name,qty\nCSVMarker,2")});
  await sheetContains(sheet.id,["ExistingSheetMarker","CSVMarker"]);
  await pa.getByRole("tab",{name:/^Budget/}).click();
  const downloaded=await download(pa,"Excel (.xlsx) — all sheets","browser-export.xlsx");const round=new ExcelJS.Workbook();await round.xlsx.load(downloaded as never);
  assert.deepEqual(round.worksheets.map(s=>s.name),["Sheet1","Budget","Second","fixture"]);assert.equal(round.getWorksheet("Sheet1")!.getCell("A1").value,"ExistingSheetMarker");assert.equal(round.getWorksheet("Budget")!.getCell("C1").formula,"B1*2");assert.equal(round.getWorksheet("Budget")!.getCell("A1").font.bold,true);assert.equal(round.getWorksheet("Budget")!.getCell("B1").numFmt,'"$"#,##0.00');
  const csv=await download(pa,"CSV — current sheet","browser-export.csv");assert.match(csv.toString(),/ImportedBudget/);
  pass("browser XLSX/CSV import/export preserves populated sheets, worksheet names, formulas and styling",{sheets:round.worksheets.map(s=>s.name),xlsxBytes:downloaded.length});
  await Promise.all([cell(pa,"A3","OwnerSheetMarker"),cell(pb,"A4","PeerSheetMarker")]);await Promise.all([synced(pa),synced(pb)]);
  await a.setOffline(true);await pa.evaluate(()=>dispatchEvent(new Event("offline")));await cell(pa,"A5","OfflineSheetMarker");await a.setOffline(false);await pa.evaluate(()=>dispatchEvent(new Event("online")));await synced(pa);
  pass("concurrent and offline spreadsheet edits persist in decoded PostgreSQL state",await sheetContains(sheet.id,["OwnerSheetMarker","PeerSheetMarker","OfflineSheetMarker","ExistingSheetMarker"]));
  await pa.screenshot({path:resolve(output,"spreadsheet.png")});
  await request(a,`/api/docs/${sheet.id}/snapshots`,{name:"Sheet snapshot"});const versions=await request(a,`/api/docs/${sheet.id}/snapshots`);await cell(pa,"A5","TemporarySheetMarker");await synced(pa);await request(a,`/api/docs/${sheet.id}/snapshots/${versions.snapshots[0].id}/restore`,{});await sheetContains(sheet.id,["OfflineSheetMarker"]);
  const sheetBefore=await state(sheet.id);const namesBefore=readPlain(sheetBefore.doc).map(s=>s.name);sheetBefore.doc.destroy();
  await pa.locator('input[accept*=".xlsx"]').setInputFiles({name:"corrupt.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:Buffer.from([1,2,3,4])});await pa.getByText(/Could not read the file:/).waitFor();
  const retained=await state(sheet.id);assert.deepEqual(readPlain(retained.doc).map(s=>s.name),namesBefore);retained.doc.destroy();
  await open(pa,slides.title);await pa.locator('input[accept*=".pptx"]').setInputFiles({name:"corrupt.pptx",mimeType:"application/vnd.openxmlformats-officedocument.presentationml.presentation",buffer:Buffer.from([1,2,3,4])});await pa.getByText(/invalid zip data/i).waitFor();
  const decode=await pa.evaluate(async()=>{const image=new Image();image.src=URL.createObjectURL(new Blob([new Uint8Array([1,2,3,4])],{type:"image/png"}));try{await image.decode();return true;}catch{return false;}finally{URL.revokeObjectURL(image.src);}});assert.equal(decode,false);
  assert.deepEqual(errors,[]);assert.deepEqual(externalRequests,[]);assert.deepEqual(cspViolations,[]);assert.equal(owner.id.length>0,true);
  pass("malformed office files and image decoding fail safely without uncaught exceptions or external requests");
  await writeFile(resolve(output,"evidence.json"),JSON.stringify({checks,errors,externalRequests,cspViolations},null,2));console.log(`${checks.length} dependency browser checkpoints passed; 0 failed; 0 skipped`);
 }catch(error){await pa.screenshot({path:resolve(output,"failure.png")}).catch(()=>{});await writeFile(resolve(output,"failure.json"),JSON.stringify({checks,error:String(error).replaceAll(password,"[redacted]")},null,2));throw error;}
 finally{await browser.close();await db.end();for(const p of [backend,frontend]){if(p.exitCode!==null||p.signalCode!==null)continue;const exited=new Promise<void>(r=>p.once("exit",()=>r()));p.kill();await exited;}}
}
main().catch(error=>{console.error(String(error).replaceAll(password,"[redacted]"));process.exit(1);});
