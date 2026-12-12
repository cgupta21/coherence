import { test, expect } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, uid } from "../src/db";

async function fixture() {
  const owner = uid(), peer = uid(), stranger = uid(), doc = uid();
  for (const id of [owner, peer, stranger]) await db.run(
    "INSERT INTO users(id,name,email,created_at) VALUES($1,'Chat test',$2,0)", [id, id+"@chat.test"]);
  await db.run("INSERT INTO documents(id,owner_id,title,created_at,updated_at) VALUES($1,$2,'Chat',0,0)", [doc,owner]);
  await db.run("INSERT INTO document_collaborators(doc_id,user_id,role,created_at) VALUES($1,$2,'viewer',0)", [doc,peer]);
  const tabs = new Map([owner,peer,stranger].map(id => [id,uid()]));
  const call = (path: string, actor = owner, method = "GET", body?: object, signal?: AbortSignal, tab = tabs.get(actor)!) => {
    const url = new URL("http://localhost:4000"+path);
    return handleApi(new Request(url.toString(), { method, signal, headers: { Authorization: "Bearer "+createToken(actor,0), "Content-Type":"application/json", "X-Coherence-Chat-Session": tab },
      ...(body ? {body:JSON.stringify(body)} : {}) }),url);
  };
  for (const actor of [owner,peer]) await call("/api/docs/"+doc+"/chat",actor);
  return {owner,peer,stranger,doc,call,path:"/api/docs/"+doc+"/chat"};
}

test("temporary chat preserves archived rows and supports send, retry, edit and delete without database chat writes", async () => {
  const f = await fixture(), id = uid();
  await db.run("INSERT INTO chat_messages(id,doc_id,user_id,text,created_at) VALUES($1,$2,$3,'Retained archive',0)",[uid(),f.doc,f.owner]);
  const archived = await db.query("SELECT * FROM chat_messages WHERE doc_id=$1",[f.doc]);
  const created = await f.call(f.path,f.owner,"POST",{id,text:"Temporary message"});
  expect(created.status).toBe(200);
  expect((await (await f.call(f.path)).json() as any).messages).toEqual([]);
  expect((await f.call(f.path,f.peer,"POST",{id,text:"Stolen ID"})).status).toBe(403);
  expect((await f.call(f.path,f.owner,"POST",{id,text:"Temporary message"})).status).toBe(200);
  expect((await f.call(f.path+"/"+id,f.peer,"PATCH",{text:"Unauthorized"})).status).toBe(403);
  expect((await f.call(f.path+"/"+id,f.owner,"PATCH",{text:"Edited"})).status).toBe(200);
  expect((await (await f.call(f.path+"/messages/"+id,f.peer)).json() as any).message.text).toBe("Edited");
  expect((await f.call(f.path,f.peer,"POST",{id:uid(),text:"Viewer chat"})).status).toBe(200);
  expect((await f.call(f.path+"/"+id,f.peer,"DELETE")).status).toBe(403);
  expect((await f.call(f.path+"/"+id,f.owner,"DELETE")).status).toBe(200);
  expect((await f.call(f.path+"/messages/"+id)).status).toBe(404);
  expect(await db.query("SELECT * FROM chat_messages WHERE doc_id=$1",[f.doc])).toEqual(archived);
  expect(await db.query("SELECT * FROM chat_reads WHERE doc_id=$1",[f.doc])).toEqual([]);
  expect(await db.query("SELECT * FROM chat_mention_notifications WHERE doc_id=$1",[f.doc])).toEqual([]);
});

test("a fresh tab cannot retrieve older messages by cursor, known ID, direct lookup or duplicate send", async () => {
  const f = await fixture(), id=uid(), fresh=uid();
  await f.call(f.path,f.owner,"POST",{id,text:"Previous session"});
  expect((await (await f.call(f.path+"?after="+id+"&known="+id,f.owner,"GET",undefined,undefined,fresh)).json() as any).messages).toEqual([]);
  expect((await f.call(f.path+"/messages/"+id,f.owner,"GET",undefined,undefined,fresh)).status).toBe(404);
  expect((await f.call(f.path,f.owner,"POST",{id,text:"Previous session"},undefined,fresh)).status).toBe(404);
  expect((await f.call(f.path+"/"+id,f.owner,"PATCH",{text:"Changed"},undefined,fresh)).status).toBe(404);
  expect((await f.call(f.path+"/"+id,f.owner,"DELETE",undefined,undefined,fresh)).status).toBe(404);
});

test("authenticated event relay delivers only to current members and closes a revoked receiver", async () => {
  const f = await fixture();
  expect((await f.call(f.path+"/events",f.stranger)).status).toBe(404);
  expect((await f.call(f.path,f.stranger,"POST",{text:"Unauthorized"})).status).toBe(404);
  const abort = new AbortController();
  const response = await f.call(f.path+"/events",f.peer,"GET",undefined,abort.signal);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body!.getReader();
  try {
    await reader.read();
    const incoming = reader.read();
    await f.call(f.path,f.owner,"POST",{id:uid(),text:"Live delivery"});
    expect(new TextDecoder().decode((await incoming).value)).toContain("Live delivery");
    await db.run("DELETE FROM document_collaborators WHERE doc_id=$1 AND user_id=$2",[f.doc,f.peer]);
    const rejected = reader.read();
    await f.call(f.path,f.owner,"POST",{id:uid(),text:"Private after revocation"});
    expect((await rejected).done).toBe(true);
    expect((await f.call(f.path,f.peer)).status).toBe(404);
  } finally { abort.abort(); }
});

test("reconnect catches new messages and edits to known messages while a fresh history is empty", async () => {
  const f=await fixture(), first=uid(), second=uid();
  await f.call(f.path,f.owner,"POST",{id:first,text:"Original"});
  await f.call(f.path,f.owner,"POST",{id:second,text:"Missed while disconnected"});
  await f.call(f.path+"/"+first,f.owner,"PATCH",{text:"Changed while disconnected"});
  const replay = await (await f.call(f.path+"?after="+first+"&known="+first)).json() as any;
  expect(replay.messages.map((m:any)=>m.text)).toEqual(["Changed while disconnected","Missed while disconnected"]);
  expect((await (await f.call(f.path)).json() as any).messages).toEqual([]);
});
