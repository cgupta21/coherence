import { describe, test, expect } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, uid, now } from "../src/db";

async function member(name: string) {
  const id = uid(), username = `${name.toLowerCase()}_${id.replace(/-/g, "").slice(0, 6)}`;
  await db.run("INSERT INTO users (id,name,email,created_at) VALUES ($1,$2,$3,$4)", [id, name, `${username}@mentions.test`, now()]);
  return { id, username, token: createToken(id, 0) };
}
type Message = { id: string; text: string; mentions: string[] };
type Response = { message: Message; members: { userId: string; username: string }[]; notifications: { id: string; messageId: string; body: string }[]; unreadCount: number };
const tabs = new Map<string, string>();
function tabFor(token: string) {
  const tab = tabs.get(token) ?? uid();
  tabs.set(token, tab);
  return tab;
}
async function request(path: string, token: string, method = "GET", body?: unknown) {
  const url = new URL(`http://localhost:4000${path}`);
  const response = await handleApi(new Request(url.toString(), { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Coherence-Chat-Session": tabFor(token) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), url);
  return { status: response.status, data: await response.json() as Response };
}
describe("Chat mentions and temporary notifications", () => {
  test("send, retry, edit, read and delete keep mentions scoped to current document members without durable notifications", async () => {
    const owner = await member("Owner"), viewer = await member("Viewer"), editor = await member("Editor"), outsider = await member("Outsider");
    const docId = uid();
    await db.run("INSERT INTO documents (id,owner_id,title,created_at,updated_at) VALUES ($1,$2,'Chat mentions',$3,$3)", [docId, owner.id, now()]);
    for (const [user, role] of [[viewer, "viewer"], [editor, "editor"]] as const) await db.run("INSERT INTO document_collaborators (doc_id,user_id,role,created_at) VALUES ($1,$2,$3,$4)", [docId, user.id, role, now()]);
    const path = `/api/docs/${docId}/chat`, id = uid();
    expect((await request(`${path}/members`, outsider.token)).status).toBe(404);
    expect((await request(`${path}/members`, viewer.token)).data.members.find((row) => row.userId === viewer.id)?.username).toBe(viewer.username);
    for (const user of [owner, viewer, editor]) expect((await request(path, user.token)).status).toBe(200);
    const body = { id, text: `Please check @${viewer.username}. @${viewer.username} @${owner.username} @${outsider.username}` };
    const sent = await request(path, owner.token, "POST", body);
    expect(sent.status).toBe(200); expect(sent.data.message.mentions).toEqual([viewer.id]);
    const retry = await request(path, owner.token, "POST", body);
    expect(retry.status).toBe(200);
    expect(retry.data.message).toEqual(sent.data.message);
    expect((await request(path, viewer.token, "POST", body)).status).toBe(403);
    const inbox = await request("/api/notifications", viewer.token);
    expect(inbox.data.unreadCount).toBe(0); expect(inbox.data.notifications).toEqual([]);
    expect((await request("/api/notifications", outsider.token)).data.unreadCount).toBe(0);
    await request("/api/notifications/read", outsider.token, "POST", { id });
    expect((await request("/api/notifications", viewer.token)).data.unreadCount).toBe(0);
    await request("/api/notifications/read", viewer.token, "POST", { id });
    expect((await request("/api/notifications", viewer.token)).data.unreadCount).toBe(0);
    expect((await request(`${path}/messages/${id}`, viewer.token)).data.message.text).toBe(body.text);
    expect((await request(`${path}/messages/${id}`, outsider.token)).status).toBe(404);
    const edited = await request(`${path}/${id}`, owner.token, "PATCH", { text: `Also @${editor.username} and @${viewer.username}` });
    expect(edited.status).toBe(200);
    expect(new Set(edited.data.message.mentions)).toEqual(new Set([editor.id, viewer.id]));
    expect((await request("/api/notifications", editor.token)).data.unreadCount).toBe(0);
    expect((await request("/api/notifications", viewer.token)).data.unreadCount).toBe(0);
    const editedAgain = await request(`${path}/${id}`, owner.token, "PATCH", { text: `Only @${editor.username}` });
    expect(editedAgain.status).toBe(200);
    expect(editedAgain.data.message.mentions).toEqual([editor.id]);
    expect((await request(`${path}/messages/${id}`, viewer.token)).data.message.mentions).toEqual([editor.id]);
    expect((await request("/api/notifications", viewer.token)).data.notifications).toHaveLength(0);
    expect((await request(`${path}/${id}`, viewer.token, "PATCH", { text: "Cannot edit" })).status).toBe(403);
    // Viewers can mention editors in chat while document editing remains read-only.
    const viewerSent = await request(path, viewer.token, "POST", { id: uid(), text: `Reply @${owner.username}` });
    expect(viewerSent.status).toBe(200); expect(viewerSent.data.message.mentions).toEqual([owner.id]);
    await db.run("DELETE FROM document_collaborators WHERE doc_id = $1 AND user_id = $2", [docId, editor.id]);
    expect((await request(`${path}/messages/${id}`, editor.token)).status).toBe(404);
    expect((await request("/api/notifications", editor.token)).data.notifications).toHaveLength(0);
    expect((await request(`${path}/${id}`, owner.token, "DELETE")).status).toBe(200);
    expect((await request(`${path}/messages/${id}`, viewer.token)).status).toBe(404);
    expect((await request(`/api/docs/${docId}/discussions`, owner.token)).status).toBe(404);
    await db.run("UPDATE documents SET deleted_at = $1 WHERE id = $2", [now(), docId]);
    expect((await request("/api/notifications", owner.token)).data.notifications).toHaveLength(0);
    expect(await db.query("SELECT id FROM chat_messages WHERE doc_id = $1", [docId])).toEqual([]);
    expect(await db.query("SELECT doc_id FROM chat_reads WHERE doc_id = $1", [docId])).toEqual([]);
    expect(await db.query("SELECT id FROM chat_mention_notifications WHERE doc_id = $1", [docId])).toEqual([]);
    await db.run("DELETE FROM documents WHERE id = $1", [docId]);
    expect(await db.get("SELECT id FROM chat_mention_notifications WHERE doc_id = $1", [docId])).toBeNull();
  });
});
