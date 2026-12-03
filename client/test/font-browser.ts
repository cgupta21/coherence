/* eslint-disable @typescript-eslint/no-explicit-any */
/** Real production typography and local font delivery against a disposable loopback database. */
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { TestProcess, portAvailable, redact } from "./process-support";
const database=process.env.FONT_DATABASE_URL||"", db=new URL(database);assert.equal(db.hostname,"127.0.0.1");assert.match(db.pathname,/^\/coherence_phase04c_/);
const out=resolve(process.env.FONT_OUTPUT!), mode=process.env.FONT_MODE||"final", frontendDir=resolve(process.env.FONT_CLIENT_DIR||process.cwd());
const app="http://localhost:4650",api="http://localhost:4651",password=randomBytes(20).toString("hex"),secret=randomBytes(32).toString("hex");
const children:TestProcess[]=[], evidence:any[]=[], fontResponses:any[]=[],external:string[]=[],errors:string[]=[],checks:string[]=[],consoleMessages:any[]=[],fontFailures:string[]=[];let stage="capture";
mkdirSync(out,{recursive:true});
async function rich(page:Page,text:string){await page.locator('.tiptap').evaluate((node:any,text)=>{node.editor.commands.insertContentAt(node.editor.state.doc.content.size-1,text);},text);}
async function main(){
 await portAvailable(4650);await portAvailable(4651);
 const back=new TestProcess('Font backend','bun',['--no-env-file','src/index.ts'],{cwd:resolve('../server'),env:{...process.env,NODE_ENV:'development',DATABASE_URL:database,TEST_DATABASE_URL:'',PG_SESSION_URL:'',JWT_SECRET:secret,PORT:'4651',CLIENT_ORIGIN:app,AUTH_RATE_LIMIT_MAX:'1000'}},[secret,password]);children.push(back);await back.ready(api+'/health','Coherence server listening');
 let front=new TestProcess('Font frontend',process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','4650'],{cwd:frontendDir,env:{...process.env,API_PROXY_TARGET:api,NEXT_TELEMETRY_DISABLED:'1'}},[secret,password]);children.push(front);await front.ready(app+'/login','Ready in');
 const browser=await chromium.launch({executablePath:['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync)});
 try{
  const context=await browser.newContext({reducedMotion:'reduce'}),page=await context.newPage();
  await page.addInitScript(()=>{(window as any).fontViolations=[];(window as any).fontShifts=[];document.addEventListener('securitypolicyviolation',e=>(window as any).fontViolations.push({directive:e.effectiveDirective,blocked:e.blockedURI}));new PerformanceObserver(list=>{for(const e of list.getEntries())if(!(e as any).hadRecentInput)(window as any).fontShifts.push((e as any).value);}).observe({type:'layout-shift',buffered:true});});
  context.on('request',r=>{if(!['localhost','127.0.0.1'].includes(new URL(r.url()).hostname))external.push(new URL(r.url()).origin+new URL(r.url()).pathname);});
  function observe(target:Page){target.on('pageerror',e=>errors.push(redact(e.message,[password,secret])));target.on('console',message=>{if(['error','warning'].includes(message.type()))consoleMessages.push({stage,type:message.type(),text:redact(message.text(),[password,secret]),path:(message.location().url||'').split(/[?#]/)[0]});});target.on('requestfailed',request=>{if(/\.(woff2?|ttf)(?:\?|$)/.test(request.url()))fontFailures.push(redact(request.url()+' '+request.failure()?.errorText,[password,secret]));});}observe(page);
  page.on('response',async r=>{if(/\.(?:woff2?|ttf)(?:\?|$)/.test(r.url())){const body=await r.body().catch(()=>null);fontResponses.push({path:new URL(r.url()).pathname,status:r.status(),mime:r.headers()['content-type'],bytes:body?.length,sha256:body?createHash('sha256').update(body).digest('hex'):null});}});
  const client=await context.newCDPSession(page);await client.send('DOM.enable');await client.send('CSS.enable');
  async function capture(name:string){
   await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(100);
   const state=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,width:innerWidth,height:document.documentElement.scrollHeight,bodyFont:getComputedStyle(document.body).fontFamily,inter:getComputedStyle(document.documentElement).getPropertyValue('--font-inter'),sora:getComputedStyle(document.documentElement).getPropertyValue('--font-sora'),faces:[...document.fonts].map(f=>({family:f.family,weight:f.weight,style:f.style,status:f.status})),samples:[...document.querySelectorAll('h1,h2,label,main p,.tiptap p,.cm-content,[role="textbox"]')].filter(e=>e.getClientRects().length).slice(0,18).map(e=>({tag:e.tagName,text:e.textContent?.slice(0,90),font:getComputedStyle(e).fontFamily,weight:getComputedStyle(e).fontWeight,style:getComputedStyle(e).fontStyle,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})),shifts:(window as any).fontShifts,violations:(window as any).fontViolations}));
   const {root}=await client.send('DOM.getDocument');const used=[];for(const selector of ['h1','.sora','p','input','.tiptap p','.cm-line']){const {nodeId}=await client.send('DOM.querySelector',{nodeId:root.nodeId,selector});if(nodeId)used.push({selector,fonts:(await client.send('CSS.getPlatformFontsForNode',{nodeId})).fonts});}
   evidence.push({name,...state,usedFonts:used});assert.deepEqual(state.violations,[]);assert.ok(state.faces.every(f=>f.status!=='error'));if(mode!=='baseline'){assert.ok(state.inter);assert.ok(state.sora);assert.ok(state.faces.some(f=>f.status==='loaded'));}
   await page.screenshot({path:resolve(out,`${name}-${state.width}.png`),fullPage:true});
  }
  for(const width of [320,390,768,1440])for(const route of ['/','/login','/signup','/privacy-policy','/terms-of-service','/cookie-policy']){await page.setViewportSize({width,height:900});await page.goto(app+route);await page.locator('main').waitFor();await capture(route.slice(1)||'home');}
  async function post(path:string,data:any){const r=await context.request.post(app+path,{headers:{Origin:app},data});assert.equal(r.status(),200,path);return r.json();}
  await post('/api/auth/signup',{name:'Font fixture',email:'font-fixture@example.test',password});
  const docs=[];for(const category of ['doc','note','code','sheet','slides'])docs.push((await post('/api/docs',{title:'Typography '+category,category,workspace:''})).doc);
  for(const doc of docs){await page.goto(app+'/app');await page.getByRole('heading',{name:doc.title,exact:true}).click();await page.getByTitle('Synced',{exact:true}).waitFor();
   if(['doc','note'].includes(doc.category))await rich(page,'Typography Aa ffi – Ελληνικά Кириллица Tiếng Việt café 123');
   if(doc.category==='code'){await page.locator('.cm-content').click();await page.keyboard.insertText('// Typography Aa 123\nconst message = "café";');}
   if(doc.category==='sheet'){await page.getByRole('textbox',{name:'Formula bar',exact:true}).fill('Typography café 123');await page.getByRole('textbox',{name:'Formula bar',exact:true}).press('Enter');}
   if(doc.category==='slides'){await page.getByRole('button',{name:'Add text box',exact:true}).click();await page.getByRole('textbox',{name:'Edit text',exact:true}).fill('Typography Aa café 123');await page.getByRole('textbox',{name:'Edit text',exact:true}).press('Escape');}
   await page.getByTitle('Synced',{exact:true}).waitFor();for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});await capture(doc.category);}
  }
  for(const route of ['/app','/profile']){await page.goto(app+route);if(route==='/app')await page.getByRole('heading',{name:'Typography doc',exact:true}).waitFor();if(route==='/profile')await page.getByRole('heading',{name:'Profile & Settings'}).waitFor();for(const width of [320,390,768,1440]){await page.setViewportSize({width,height:900});await capture(route.slice(1));}}
  checks.push('52 real public/auth/profile/workspace/five-editor width cases, font completion, computed styles, actual rendered font names, layout and CSP');
  assert.deepEqual(errors,[]);assert.equal(external.some(u=>/fonts\.(googleapis|gstatic)\.com/.test(u)),false);assert.ok(fontResponses.length>=2);assert.ok(fontResponses.every(r=>r.status===200&&r.path.startsWith('/_next/static/media/')&&/font\//.test(r.mime)));
  if(mode!=='baseline'){
   const manifest=JSON.parse(readFileSync(resolve('src/fonts/manifest.json'),'utf8'));for(const font of manifest.fonts)assert.ok(fontResponses.some(r=>r.sha256===font.sha256),font.family+' served bytes');
   for(const font of manifest.fonts){const r=await context.request.get(app+font.license.publicPath);assert.equal(r.status(),200);assert.equal(createHash('sha256').update(await r.body()).digest('hex'),font.license.sha256);}
   const cache=await page.evaluate(async()=>{await navigator.serviceWorker.ready;const assets=await caches.open('coherence-assets-v3');const urls=(await assets.keys()).filter(r=>/\.(woff2|ttf)$/.test(r.url));return Promise.all(urls.map(async r=>{const b=await (await assets.match(r))!.arrayBuffer();return{path:new URL(r.url).pathname,bytes:b.byteLength};}));});assert.ok(cache.length>=2);checks.push('Served font hashes and public license notices match manifest; approved same-origin worker cache contains fonts');

   stage="print";const printEvidence=[];
   for(const doc of docs.filter(d=>['doc','slides'].includes(d.category))){
    await page.goto(app+'/app');await page.getByRole('heading',{name:doc.title,exact:true}).click();await page.getByTitle('Synced',{exact:true}).waitFor();
    await page.evaluate(()=>{const original=Node.prototype.appendChild,target=window as any;target.printProbe=[];target.restorePrintAppend=()=>{Node.prototype.appendChild=original;};Node.prototype.appendChild=function(this:Node,child:Node){const result=original.call(this,child);if(child instanceof HTMLIFrameElement){const onload=child.onload;child.onload=function(event){if(child.contentWindow)child.contentWindow.print=()=>{target.printProbe.push({text:child.contentDocument?.body.innerText,family:child.contentWindow!.getComputedStyle(child.contentDocument!.body).fontFamily,fontFaces:child.contentDocument!.fonts.size});};onload?.call(child,event);};}return result;} as typeof Node.prototype.appendChild;});
    await page.getByTitle('Export',{exact:true}).click();await page.getByRole('menuitem',{name:doc.category==='doc'?'PDF (print)':'PDF (print slides)',exact:true}).click();await expect.poll(()=>page.evaluate(()=>(window as any).printProbe.length)).toBe(1);
    const print=await page.evaluate(()=>{const target=window as any;target.restorePrintAppend();return target.printProbe[0];});assert.match(print.text,/Typography/);assert.equal(print.fontFaces,0);printEvidence.push({category:doc.category,...print});
   }
   writeFileSync(resolve(out,'print-evidence.json'),JSON.stringify(printEvidence,null,2));checks.push('Rich and slide PDF export invoke real print-frame flow with existing fallback fonts; no app font embedding claimed');

   stage="upgrade";
   // Real v4 -> current rollout: stop only our backend to retain a genuinely unsynchronized draft.
   const baselineDir=resolve(process.env.FONT_BASELINE_CLIENT_DIR||'');assert.ok(existsSync(resolve(baselineDir,'.next/BUILD_ID')),'An explicit baseline production build is required for upgrade verification');
   await front.stop();
   async function launch(directory:string){const proc=new TestProcess('Upgrade frontend',process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','4650'],{cwd:directory,env:{...process.env,API_PROXY_TARGET:api,NEXT_TELEMETRY_DISABLED:'1'}},[secret,password]);children.push(proc);await proc.ready(app+'/login','Ready in');return proc;}
   front=await launch(baselineDir);const upgrade=await browser.newContext({reducedMotion:'reduce'}),oldPage=await upgrade.newPage();observe(oldPage);
   const signup=await upgrade.request.post(app+'/api/auth/signup',{headers:{Origin:app},data:{name:'Upgrade fixture',email:'upgrade-font@example.test',password}});assert.equal(signup.status(),200);
   const created=await upgrade.request.post(app+'/api/docs',{headers:{Origin:app},data:{title:'Upgrade draft',category:'doc',workspace:''}});assert.equal(created.status(),200);
   await oldPage.goto(app+'/app');await oldPage.getByRole('heading',{name:'Upgrade draft',exact:true}).click();await oldPage.getByTitle('Synced',{exact:true}).waitFor();
   await expect.poll(()=>oldPage.evaluate(async()=>!!navigator.serviceWorker.controller&&await caches.has('coherence-shell-v4')),{timeout:30000}).toBe(true);
   await oldPage.evaluate(()=>document.fonts.ready);await upgrade.setOffline(true);await rich(oldPage,' UnsyncedFontUpgradeMarker ');
   const beforeNames=await oldPage.evaluate(async()=>(await indexedDB.databases()).map(d=>d.name).filter(Boolean));
   await back.stop();await front.stop();front=await launch(frontendDir);await upgrade.setOffline(false);
   await oldPage.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration();await r!.update();}).catch(e=>{if(!String(e).includes('Execution context was destroyed'))throw e;});
   await expect.poll(async()=>{try{return await oldPage.evaluate(async()=>await caches.has('coherence-shell-v6')&&!await caches.has('coherence-shell-v4'));}catch(e){if(String(e).includes('Execution context was destroyed'))return false;throw e;}},{timeout:30000}).toBe(true);
   await oldPage.getByRole('heading',{name:'Upgrade draft',exact:true}).click();await expect(oldPage.locator('.tiptap')).toContainText('UnsyncedFontUpgradeMarker');await oldPage.evaluate(()=>document.fonts.ready);
   await upgrade.setOffline(true);await oldPage.close();const cold=await upgrade.newPage();observe(cold);const coldClient=await upgrade.newCDPSession(cold);await coldClient.send('Network.enable');await coldClient.send('Network.setCacheDisabled',{cacheDisabled:true});
   await cold.goto(app+'/app');await cold.getByRole('heading',{name:'Upgrade draft',exact:true}).click();await expect(cold.locator('.tiptap')).toContainText('UnsyncedFontUpgradeMarker');await cold.evaluate(()=>document.fonts.ready);
   const offline=await cold.evaluate(async()=>{const names=(await indexedDB.databases()).map(d=>d.name).filter(Boolean),cache=await caches.open('coherence-assets-v3'),requests=await cache.keys(),fonts=[];for(const req of requests.filter(r=>/\.woff2$/.test(r.url))){const data=await(await cache.match(req))!.arrayBuffer();fonts.push({path:new URL(req.url).pathname,sha256:[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(n=>n.toString(16).padStart(2,'0')).join('')});}return{names,fonts,paths:requests.map(r=>new URL(r.url).pathname),faces:[...document.fonts].filter(f=>f.status==='loaded').map(f=>({family:f.family,weight:f.weight})),bodyFont:getComputedStyle(document.body).fontFamily};});
   for(const name of beforeNames)assert.ok(offline.names.includes(name));for(const font of manifest.fonts)assert.ok(offline.fonts.some(f=>f.sha256===font.sha256));assert.ok(offline.paths.every(p=>!/^\/api(?:\/|$)/i.test(p)));assert.ok(offline.faces.length>=2);
   writeFileSync(resolve(out,'upgrade-offline.json'),JSON.stringify(offline,null,2));await cold.screenshot({path:resolve(out,'upgrade-offline.png'),fullPage:true});checks.push('Real prior-version worker upgrade preserves unsynchronized account draft; cold offline reload uses current cached fonts with HTTP cache disabled and no private API cache');await upgrade.close();

  }
  assert.deepEqual(fontFailures,[]);assert.ok(!consoleMessages.some(m=>/OTS parsing|Failed to decode|Refused to load.*font/i.test(m.text)));
  writeFileSync(resolve(out,'evidence.json'),JSON.stringify({mode,browser:browser.version(),checks,evidence,fontResponses,external,errors,consoleMessages,fontFailures},null,2));console.log('PASS '+mode+' typography capture: '+evidence.length+' cases');
 }finally{await browser.close();}
}
void main().catch(e=>{console.error(String(e).replaceAll(password,'[redacted]').replaceAll(secret,'[redacted]'));writeFileSync(resolve(out,'failure.json'),JSON.stringify({checks,evidence,error:String(e)},null,2));process.exitCode=1;}).finally(async()=>{for(const child of children.reverse())await child.stop();});
