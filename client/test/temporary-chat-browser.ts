import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium, expect, type Page } from "@playwright/test";
import { app, timeout, signup, openWorkspace, invite, withWorkspace } from "./workspace-browser-fixture";

async function main() {
  await withWorkspace(async () => {
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || [
      "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find(existsSync) });
    try {
      const owner = await browser.newContext({ serviceWorkers:"block", viewport:{width:1500,height:950} });
      const peer = await browser.newContext({ serviceWorkers:"block", viewport:{width:1500,height:950} });
      const [, email] = await Promise.all([signup(owner,"Chatowner"),signup(peer,"Chatpeer")]);
      const a=await owner.newPage(), b=await peer.newPage();
      const errors: string[]=[];
      for (const page of [a,b]) page.on("pageerror",e=>errors.push(e.message));
      const created = await owner.request.post(app+"/api/docs",{headers:{Origin:app},data:{title:"Temporary chat test",category:"doc"}});
      assert.equal(created.status(),200);
      const {doc}=await created.json();
      const open=async(page:Page)=>{
        const relay = page.waitForResponse(r => r.url().includes("/api/docs/"+doc.id+"/chat/events") && r.status() === 200, {timeout:30000});
        await openWorkspace(page);
        await page.getByRole("heading",{name:"Temporary chat test",exact:true}).click();
        await page.getByRole("button",{name:"Chat Tab",exact:true}).click();
        await expect(page.getByRole("textbox",{name:"Chat message",exact:true})).toBeVisible({timeout});
        await relay;
      };
      await open(a);
      await invite(a,email,"viewer");
      await open(b);
      const send=async(page:Page,text:string)=>{
        await page.getByRole("textbox",{name:"Chat message",exact:true}).fill(text);
        const accepted = page.waitForResponse(r=>r.url().endsWith("/api/docs/"+doc.id+"/chat") && r.request().method()==="POST",{timeout:30000});
        await page.getByRole("button",{name:"Send Message",exact:true}).click();
        const response=await accepted;
        assert.equal(response.status(),200);
      };
      await send(a,"Session message one");
      await expect(b.getByText("Session message one",{exact:true})).toBeVisible({timeout});
      await open(b);
      await expect(b.getByText("Session message one",{exact:true})).toBeVisible({timeout});
      await peer.setOffline(true);
      await expect(b.getByText("Session message one",{exact:true})).toBeVisible();
      await send(a,"Message during disconnect");
      await peer.setOffline(false);
      await expect(b.getByText("Message during disconnect",{exact:true})).toBeVisible({timeout:30000});
      const fresh=await peer.newPage();
      await open(fresh);
      await expect(fresh.getByText("Session message one",{exact:true})).toHaveCount(0);
      await expect(fresh.getByText("Message during disconnect",{exact:true})).toHaveCount(0);
      await send(a,"New live message");
      await expect(fresh.getByText("New live message",{exact:true})).toBeVisible({timeout});
      const tab = await a.evaluate(() => Object.keys(sessionStorage).filter(k=>k.endsWith(":session")).map(k=>sessionStorage.getItem(k))[0]);
      const first=await owner.request.get(app+"/api/docs/"+doc.id+"/chat",{headers:{"X-Coherence-Chat-Session":tab!}});
      assert.deepEqual((await first.json()).messages,[]);
      await a.getByRole("button",{name:"Edit message",exact:true}).first().click();
      await a.getByRole("textbox",{name:"Edit chat message",exact:true}).fill("Edited session message");
      await a.getByRole("button",{name:"Save",exact:true}).last().click();
      await expect(b.getByText("Edited session message",{exact:true})).toBeVisible({timeout});
      await b.getByRole("heading",{name:"Welcome to Coherence",exact:true}).click();
      await expect(b.getByText("Edited session message",{exact:true})).toHaveCount(0);
      await b.getByRole("heading",{name:"Temporary chat test",exact:true}).click();
      await b.getByRole("button",{name:"Chat Tab",exact:true}).click();
      await expect(b.getByText("Edited session message",{exact:true})).toBeVisible({timeout});
      await a.getByRole("button",{name:"Delete message",exact:true}).first().click();
      await a.getByRole("dialog").getByRole("button",{name:"Delete message",exact:true}).click();
      await expect(b.getByText("Edited session message",{exact:true})).toHaveCount(0);
      const storage=await b.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith("coherence_chat_v2:")));
      assert.ok(storage.length);
      await b.getByRole("link",{name:"Sign out",exact:true}).click();
      await expect.poll(()=>b.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith("coherence_chat_v2:")).length)).toBe(0);
      assert.deepEqual(errors,[]);
      console.info("PASS temporary chat: live delivery, edit/delete, reload, switching, disconnect replay, fresh tab isolation, logout cleanup and viewer chat");
    } finally { await browser.close(); }
  });
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
