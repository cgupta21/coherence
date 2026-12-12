import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { getSessionChat, setSessionChat, connectSessionChat, sessionNotifications } from "../src/lib/sessionChat";
import { identityStore, clearTabChat } from "../src/lib/offlineStore";

const browser = new JSDOM("", { url: "http://localhost:3000" });
Object.assign(globalThis, { window: browser.window, sessionStorage: browser.window.sessionStorage, localStorage: browser.window.localStorage });
const user = { id:"account-one",name:"Test",email:"test@example.test",bio:"",organization:"",location:"" };

test("session chat survives refresh and switching and isolates accounts and documents", () => {
  identityStore.save(user);
  const messages = [{ id:"message",docId:"document",userId:user.id,userName:user.name,text:"Temporary",createdAt:1,localStatus:"sent" as const }];
  setSessionChat(user.id,"document",messages);
  assert.deepEqual(getSessionChat(user.id,"document"),messages);
  assert.deepEqual(getSessionChat(user.id,"other"),[]);
  assert.deepEqual(getSessionChat("other-account","document"),[]);
  assert.ok(!JSON.stringify(localStorage).includes("Temporary"));
  clearTabChat(user.id);
  assert.deepEqual(getSessionChat(user.id,"document"),[]);
  identityStore.save({...user,id:"other-account"});
  setSessionChat(user.id,"document",messages);
  assert.deepEqual(getSessionChat(user.id,"document"),[]);
});

test("relay caches incoming history while the panel is closed and fresh tab storage starts empty", () => {
  identityStore.save(user);
  let stream: { onmessage?: (event: {data:string})=>void; close():void } | undefined;
  class FakeSource {
    onmessage?: (event:{data:string})=>void;
    close() {}
    constructor(){ stream=this; }
  }
  Object.assign(globalThis,{EventSource:FakeSource});
  const stop=connectSessionChat(user.id,"document");
  stream!.onmessage!({data:JSON.stringify({type:"message",message:{id:"peer",docId:"document",userId:"peer",userName:"Peer",text:"Mention",mentions:[user.id],createdAt:2}})});
  assert.equal(getSessionChat(user.id,"document")[0].text,"Mention");
  assert.equal(sessionNotifications().unreadCount,1);
  stop();
  sessionStorage.clear();
  assert.deepEqual(getSessionChat(user.id,"document"),[]);
  assert.equal(sessionNotifications().unreadCount,0);
});
