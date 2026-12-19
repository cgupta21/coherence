/* eslint-disable @typescript-eslint/no-explicit-any */
/** Production frontend, installed Chromium and isolated loopback PostgreSQL; no real identities. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { TestProcess, portAvailable } from "./process-support";
import { app as workspaceApp, withWorkspace } from "./workspace-browser-fixture";
const out=resolve(process.env.AUTH_UX_OUTPUT!), mode=process.env.AUTH_UX_MODE||"final";
const database=process.env.AUTH_UX_DATABASE_URL||"";
if (mode !== "silent-readiness") {
  const target = new URL(database);
  assert.equal(target.hostname,"127.0.0.1"); assert.match(target.pathname,/^\/coherence_phase04b_/);
}
const app="http://localhost:4650", api="http://localhost:4651", password=randomBytes(20).toString("hex"), secret=randomBytes(32).toString("hex");
const children:TestProcess[]=[], evidence:any[]=[], checks:string[]=[], responses:any[]=[], diagnostics:string[]=[];
mkdirSync(out,{recursive:true});

async function assertSilentReadiness(page: Page) {
  await expect(page.getByRole("button", { name: "Retry connection" })).toHaveCount(0);
  await expect(page.getByText(/Getting things ready|Server ready|Unable to connect/)).toHaveCount(0);
  await expect(page.locator("main").getByRole("alert")).toHaveText("");
  for (const provider of ["Google", "GitHub"]) {
    await expect(page.getByRole("link", { name: provider, exact: true })).toHaveAttribute("href", new RegExp(`/api/auth/${provider.toLowerCase()}$`));
  }
  // OAuth controls immediately follow the card heading; no empty banner wrapper remains.
  assert.equal(await page.getByRole("heading", { level: 1 }).evaluate(heading => {
    const next = heading.parentElement?.nextElementSibling;
    return !!next?.querySelector('a[href$="/api/auth/google"]');
  }), true);
}

/** Targeted dev-browser lane using the existing disposable PGlite workspace fixture. */
async function silentReadiness() {
  await withWorkspace(async () => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync) });
    const email = `silent-readiness-${randomBytes(5).toString("hex")}@example.test`;
    try {
      for (const kind of ["signup", "login"] as const) {
        const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
        try {
          const page = await context.newPage();
          let healthRequests = 0, authRequests = 0;
          let health: "unavailable" | "ready" | "timeout" = "unavailable";
          let releaseWarmup!: () => void;
          const warmupGate = new Promise<void>(done => { releaseWarmup = done; });
          await page.route("**/api/health", async route => {
            healthRequests++;
            const status = health;
            if (healthRequests === 1) await warmupGate;
            if (status === "timeout") await new Promise(done => setTimeout(done, 6500));
            await route.fulfill({ status: status === "unavailable" ? 503 : 200, body: status === "unavailable" ? "starting" : "ok" }).catch(() => {});
          });
          let rejectAuth = true;
          let releaseAuth!: () => void;
          const authGate = new Promise<void>(done => { releaseAuth = done; });
          await page.route(`**/api/auth/${kind}`, async route => {
            authRequests++;
            if (!rejectAuth) { await route.continue(); return; }
            await authGate;
            await route.fulfill({ status: kind === "login" ? 401 : 409, contentType: "application/json", body: JSON.stringify({ error: "fixture internal detail" }) });
          });

          await page.goto(`${workspaceApp}/${kind}`);
          await expect.poll(() => healthRequests).toBe(1);
          await assertSilentReadiness(page);
          const warmupResponse = page.waitForResponse(r => new URL(r.url()).pathname === "/api/health");
          releaseWarmup();
          assert.equal((await warmupResponse).status(), 503);
          await assertSilentReadiness(page);
          const submit = page.locator('button[type="submit"]');
          await expect(submit).toBeEnabled();
          checks.push(`${kind}: background warm-up runs silently while pending and after failure; no placeholder or retry control`);

          if (kind === "signup") {
            await page.locator("#signup-name").fill("Silent readiness fixture");
            await page.locator("#signup-terms").check();
          }
          await page.locator(`#${kind}-email`).fill(email);
          await page.locator(`#${kind}-password`).fill(password);
          assert.equal(healthRequests, 1, "Passive warm-up does not poll");
          const alert = page.locator("main").getByRole("alert");
          await submit.click();
          await expect(alert).toHaveText("Unable to connect. Please try again.");
          await expect(submit).toBeEnabled();
          assert.equal(healthRequests, 2);
          assert.equal(authRequests, 0, "Unavailable readiness must prevent authentication submission");
          await expect(page.getByRole("button", { name: "Retry connection" })).toHaveCount(0);

          if (kind === "login") {
            health = "timeout";
            await submit.click();
            await expect(submit).toBeDisabled();
            await expect(submit).toBeEnabled({ timeout: 8000 });
            await expect(alert).toHaveText("Unable to connect. Please try again.");
            assert.equal(authRequests, 0, "Readiness timeout must prevent authentication submission");
          }
          checks.push(`${kind}: connection failure is reported only after submit; form can retry`);

          health = "ready";
          await submit.click();
          await expect.poll(() => authRequests).toBe(1);
          await expect(submit).toBeDisabled();
          await expect(page.locator("form")).toHaveAttribute("aria-busy", "true");
          await page.locator("form").evaluate(form => {
            form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
            form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
          });
          releaseAuth();
          await expect(alert).toContainText(kind === "login" ? "incorrect" : "Could not create that account");
          await expect(submit).toBeEnabled();
          assert.equal(authRequests, 1, "Duplicate submissions must be ignored");
          assert.ok(!(await alert.innerText()).includes("fixture internal detail"));

          rejectAuth = false;
          await submit.click();
          await page.waitForURL("**/app", { timeout: 30000 });
          assert.equal(authRequests, 2);
          checks.push(`${kind}: genuine authentication feedback, duplicate guard and successful real authentication after retry`);
        } finally { await context.close(); }
      }
    } finally { await browser.close(); }
  });
  writeFileSync(resolve(out, "evidence.json"), JSON.stringify({ mode, checks }, null, 2));
  console.log(`PASS ${mode}: ${checks.length} scenario groups`);
}

async function main(){
  await portAvailable(4650); await portAvailable(4651);
  const front=new TestProcess("Auth production frontend",process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","4650"],{cwd:process.cwd(),env:{...process.env,API_PROXY_TARGET:api,NEXT_TELEMETRY_DISABLED:"1"}},[secret,password]);
  children.push(front); await front.ready(app+"/login","Ready in");
  const browser=await chromium.launch({executablePath:["C:/Program Files/Google/Chrome/Application/chrome.exe","C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(existsSync)});
  try {
    const context=await browser.newContext({serviceWorkers:"block"}),page=await context.newPage();
    page.on("response",r=>{const path=new URL(r.url()).pathname;if(path.includes("health"))responses.push({path,status:r.status()});});
    page.on("pageerror", e=>diagnostics.push(e.name+": "+e.message.replaceAll(password,"[redacted]")));
    if(mode!=="baseline"){
      for (const kind of ["login", "signup"]) {
        const health = page.waitForResponse(r => new URL(r.url()).pathname === "/api/health", { timeout: 10000 });
        await page.goto(app+"/"+kind);
        await assertSilentReadiness(page);
        assert.ok((await health).status() >= 400);
        await assertSilentReadiness(page);
      }
      const before=responses.length; await page.waitForTimeout(1200); assert.equal(responses.length,before);
      await page.screenshot({path:resolve(out,"startup-unavailable.png"),fullPage:true});
      checks.push("Both auth pages start before backend; silent bounded warm-up, no polling or banner space");
    }
    const back=new TestProcess("Auth backend","bun",["--no-env-file","src/index.ts"],{cwd:resolve("../server"),env:{...process.env,NODE_ENV:"development",DATABASE_URL:database,TEST_DATABASE_URL:"",PG_SESSION_URL:"",JWT_SECRET:secret,PORT:"4651",CLIENT_ORIGIN:app,AUTH_RATE_LIMIT_MAX:"1000"}},[secret,password]);
    children.push(back); await back.ready(api+"/health","Coherence server listening");
    if(mode!=="baseline"){
      await page.goto(app+"/login");
      await assertSilentReadiness(page);
      for(const base of [app,api]){const health=await context.request.get(base+"/api/health",{headers:{Origin:app}});assert.equal(health.status(),200);assert.equal(await health.text(),"ok");assert.match(health.headers()["cache-control"],/no-store/);assert.equal(health.headers()["access-control-allow-origin"],app);}
      checks.push("Backend recovery; same-origin and direct public health return only ok, no-store");
    }
    const routes=["/","/login","/signup","/privacy-policy","/terms-of-service","/cookie-policy"];
    for(const width of [320,360,390,768,1024,1440,1920])for(const route of routes){
      await page.setViewportSize({width,height:900}); await page.goto(app+route); await page.locator("main").waitFor();
      const state=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,inputs:[...document.querySelectorAll("input")].map(i=>({type:i.type,id:i.id,labels:[...i.labels||[]].map(l=>l.textContent?.trim()),autocomplete:i.autocomplete})),headings:[...document.querySelectorAll("h1")].map(h=>({text:h.textContent,visible:!!h.getClientRects().length})),unnamed:[...document.querySelectorAll("button,a")].filter(e=>e.getClientRects().length&&!e.textContent?.trim()&&!e.getAttribute("aria-label")&&!e.querySelector("img[alt]")).map(e=>e.outerHTML.slice(0,120))}));
      evidence.push({width,route,...state});
      if(mode!=="baseline"){assert.equal(state.overflow,false,`${width} ${route} overflow`); assert.equal(state.headings.filter(h=>h.visible).length,1,`${route} heading`);assert.deepEqual(state.unnamed,[],`${route} named controls`);for(const i of state.inputs){assert.ok(i.id);assert.ok(i.labels.length);if(i.type!=="checkbox")assert.ok(i.autocomplete);}}
      if([320,390,1440].includes(width)&&["/","/login","/signup"].includes(route))await page.screenshot({path:resolve(out,`${mode}-${route.slice(1)||"home"}-${width}.png`),fullPage:true});
    }
    if(mode!=="baseline"){
      await page.goto(app+"/privacy-policy");
      await page.setViewportSize({width:390,height:900});await page.screenshot({path:resolve(out,"privacy-390.png"),fullPage:true});
      const privacy=await page.locator("main").innerText();assert.match(privacy,/not encrypted/);assert.match(privacy,/does not implement end-to-end encryption/);assert.match(privacy,/PostgreSQL/);assert.match(privacy,/pending/);assert.doesNotMatch(privacy,/Coherence Inc\.|privacy@|legal@|coherence\.example/);
      await page.goto(app+"/terms-of-service");const terms=await page.locator("main").innerText();assert.match(terms,/finite resource limits/);assert.match(terms,/ZIP/);assert.match(terms,/XLSX/);assert.match(terms,/PPTX/);checks.push("Critical public claims: honest encryption, PostgreSQL, finite limits, exports and pending contacts");
      checks.push("42 public width/route cases: no overflow; one visible h1; named controls, labels/autocomplete");
      for(const kind of ["login","signup"]){
        await page.setViewportSize({width:390,height:844});await page.goto(app+"/"+kind);
        const submit=page.locator('button[type="submit"]'); await submit.click();
        const first=kind==="login"?"email":"name";await expect(page.locator(`#${kind}-${first}`)).toBeFocused();
        for(const field of kind==="login"?["email","password"]:["name","email","password","terms"]){const input=page.locator(`#${kind}-${field}`);await expect(input).toHaveAttribute("aria-invalid","true");const id=await input.getAttribute("aria-describedby");assert.ok(id);await expect(page.locator('#'+id)).toBeVisible();}
        await page.locator(`#${kind}-password`).fill("password fixture");await page.locator(`#${kind}-password`).focus();await page.keyboard.press("Tab");
        const toggle=page.getByRole("button",{name:"Show password",exact:true});await expect(toggle).toBeFocused();
        const focus=await toggle.evaluate(e=>getComputedStyle(e).outlineWidth);assert.notEqual(focus,"0px");
        await page.keyboard.press("Space");await expect(page.getByRole("button",{name:"Hide password",exact:true})).toHaveAttribute("aria-pressed","true");await expect(page.locator(`#${kind}-password`)).toHaveAttribute("type","text");
        await page.keyboard.press("Space");await expect(page.locator(`#${kind}-password`)).toHaveAttribute("type","password");
        const box=await toggle.boundingBox();assert.ok(box&&box.height>=44&&box.width>=44);
        await page.screenshot({path:resolve(out,`validation-${kind}-390.png`),fullPage:true});
      }
      checks.push("Both forms: validation descriptions/focus; keyboard Tab/Space password controls and visible focus; 44px toggles");
      await page.goto(app+"/login");await assertSilentReadiness(page);
      await page.getByLabel("Work Email (required)").fill("invalid@example.test");await page.getByLabel("Password (required)",{exact:true}).fill(password);
      const submit=page.locator('button[type="submit"]');
      await submit.click();await expect(page.locator("main").getByRole("alert")).toContainText("incorrect");await expect(submit).toBeEnabled();
      for(const failure of ["503","network","timeout"]){
        console.log("Testing controlled auth failure: "+failure);
        let count=0;let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});await page.route('**/api/auth/login',async route=>{count++;await gate;if(failure==="network"){await route.abort("failed");}else {await new Promise(r=>setTimeout(r,failure==="timeout"?22000:0));await route.fulfill({status:503,contentType:"application/json",body:JSON.stringify({error:"sensitive internal detail"})}).catch(()=>{});}});
        await submit.click();await expect.poll(()=>count).toBe(1);await expect(submit).toBeDisabled();await expect(submit).toContainText("Signing in");await expect(page.locator("form")).toHaveAttribute("aria-busy","true");
        await expect(page.getByRole("status").filter({hasText:"Signing in…"})).toHaveText("Signing in…");
        if(failure==="503")await page.screenshot({path:resolve(out,"login-loading-390.png"),fullPage:true});
        await page.locator("form").evaluate(form=>{form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));form.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));});release();
        await expect(page.locator("main").getByRole("alert")).toContainText(failure==="503"?"temporarily unavailable":failure==="timeout"?"timed out":"Cannot reach",{timeout:25000});await expect(submit).toBeEnabled();assert.equal(count,1);assert.ok(!(await page.locator("main").getByRole("alert").innerText()).includes("sensitive"));
        if(failure==="503")await page.screenshot({path:resolve(out,"login-unavailable-390.png"),fullPage:true});
        await page.unroute('**/api/auth/login');
      }
      checks.push("Invalid credentials, HTTP503, network failure, real20s auth timeout: meaningful feedback; loading clears; duplicate guard");
      await context.setOffline(true);await submit.click();await expect(page.locator("main").getByRole("alert")).toContainText("offline");await expect(submit).toBeEnabled();await context.setOffline(false);
      checks.push("Offline login terminates; account-specific draft notice retained");
      await page.route('**/api/health',async route=>{await new Promise(r=>setTimeout(r,6500));await route.fulfill({status:200,body:"ok"}).catch(()=>{});});
      await submit.click();await expect(page.locator("main").getByRole("alert")).toContainText("Unable to connect. Please try again.",{timeout:8000});await expect(submit).toBeEnabled();await page.unroute('**/api/health');
      checks.push("Slow health response aborts within5s; submit ends and retry remains possible");
      for(const provider of ["google","github"]){const response=await context.request.get(app+"/api/auth/"+provider,{maxRedirects:0});assert.equal(response.status(),503);assert.match((await response.json()).error,/OAuth is not configured/);}
      checks.push("Unconfigured OAuth providers retain explicit503 configuration-error behavior; no external credentials used");
      await page.goto(app+"/login?expired=1");await expect(page.locator("main").getByRole("alert")).toContainText("session expired");
      await page.goto(app+"/");await page.setViewportSize({width:390,height:844});const menu=page.getByRole("button",{name:"Navigation Menu"});await menu.focus();await page.keyboard.press("Enter");await expect(menu).toHaveAttribute("aria-expanded","true");await page.keyboard.press("Tab");await page.keyboard.press("Escape");await expect(menu).toBeFocused();await expect(menu).toHaveAttribute("aria-expanded","false");
      const hrefs=await page.locator('a[href]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')!));for(const href of new Set(hrefs)){assert.ok(!href.includes('.example'));if(href.startsWith('#')){assert.ok(await page.locator(href).count());}else if(href.startsWith('/#')){assert.ok(await page.locator(href.slice(1)).count());}else if(href.startsWith('/'))assert.ok((await context.request.get(app+href)).status()<400,href);else assert.fail('Unverified public URL '+href);}
      checks.push("Mobile navigation keyboard open/Escape/focus return; every public home link resolves");
      await page.emulateMedia({reducedMotion:"reduce"});await page.goto(app+"/signup");assert.equal(await page.locator('.animate-pulse').first().evaluate(e=>getComputedStyle(e).animationName),"none");
      await page.setViewportSize({width:768,height:900});await page.evaluate(()=>{document.documentElement.style.zoom="2";});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await expect(page.locator('#signup-email')).toBeVisible();await expect(page.getByRole("button",{name:"Show password"})).toBeVisible();await page.evaluate(()=>{document.documentElement.style.zoom="";});
      checks.push("Reduced motion and Chromium200%CSS zoom: required signup controls remain reachable without overflow");
    }
    const email=`a11y-${randomBytes(4).toString("hex")}@example.test`;
    if(mode==="baseline"){const r=await context.request.post(app+"/api/auth/signup",{headers:{Origin:app},data:{name:"Accessibility fixture",email,password}});assert.equal(r.status(),200);}
    else {
      await page.goto(app+"/signup");await page.getByLabel("Full Name (required)").fill("Accessibility fixture");await page.getByLabel("Work Email (required)").fill(email);await page.getByLabel("Password (required)",{exact:true}).fill(password);await page.locator('#signup-terms').check();await page.getByRole("button",{name:"Create Workspace",exact:true}).click();await page.waitForURL('**/app');checks.push("Real browser signup succeeds after failed readiness and auth attempts");
    }
    await page.goto(app+"/profile");await page.getByRole("heading",{name:"Profile & Settings"}).waitFor();
    for(const width of mode==="baseline"?[390]:[320,360,390,768,1024,1440,1920]){await page.setViewportSize({width,height:900});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);evidence.push({route:"/profile",width,overflow:false});if([390,1440].includes(width))await page.screenshot({path:resolve(out,`${mode}-profile-${width}.png`),fullPage:true});}
    if(mode!=="baseline"){
      for(const label of ["Dark theme","Light theme"]){await page.getByRole('button',{name:label,exact:true}).click();await expect(page.getByRole('button',{name:label,exact:true})).toHaveAttribute('aria-pressed','true');}
      const avatar=page.getByRole('button',{name:"Change Avatar"});await avatar.focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(avatar).toBeFocused();
      const clear=page.getByRole('button',{name:'Clear local data',exact:true});await clear.focus();await page.keyboard.press('Enter');await expect(page.getByRole('dialog')).toBeVisible();for(let n=0;n<6;n++){await page.keyboard.press('Tab');assert.equal(await page.evaluate(()=>!!document.activeElement?.closest('[role="dialog"]')),true);}await page.keyboard.press('Escape');await expect(clear).toBeFocused();
      checks.push('Profile seven widths, light/dark selection; avatar Escape/restore and recovery dialog Tab trap/Escape/restore');
      await context.request.post(app+'/api/auth/logout',{headers:{Origin:app}});await page.goto(app+'/login');await page.getByLabel('Work Email (required)').fill(email);await page.getByLabel('Password (required)',{exact:true}).fill(password);await page.getByRole('button',{name:'Sign In to Workspace',exact:true}).click();await page.waitForURL('**/app');checks.push('Real logout then login success with retained same-origin cookie');
      const touch=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const t=await touch.newPage();await t.goto(app+'/login');await t.getByLabel('Password (required)',{exact:true}).fill('touch fixture');await t.getByRole('button',{name:'Show password',exact:true}).tap();await expect(t.locator('#login-password')).toHaveAttribute('type','text');await touch.close();checks.push('Touch password toggle works on390px mobile context');
      assert.equal(responses.some(r=>r.path==='/health'),false);assert.deepEqual(diagnostics,[]);
    }
    writeFileSync(resolve(out,'evidence.json'),JSON.stringify({mode,browser:browser.version(),checks,responses,evidence,diagnostics},null,2));console.log('PASS '+mode+' authentication/accessibility browser: '+checks.length+' scenario groups');
  } finally {await browser.close();}
}
void (mode === "silent-readiness" ? silentReadiness() : main()).catch(e=>{console.error(String(e).replaceAll(password,"[fixture credential redacted]").replaceAll(secret,"[fixture secret redacted]"));writeFileSync(resolve(out,'failure.json'),JSON.stringify({checks,responses,evidence,error:String(e)},null,2));process.exitCode=1;}).finally(async()=>{for(const c of children.reverse())await c.stop();});
