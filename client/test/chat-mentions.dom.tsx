import "./dom-setup";
import React from "react";
import assert from "node:assert/strict";
import { ChatPanel } from "../src/components/workspace/ChatPanel";
import type { ChatMember, ChatMessage } from "../src/lib/api";
import { mount, settle, installFetch, must, mustLabel, setValue, key } from "./ui";

async function main() {
  const members: ChatMember[] = [{ userId: "ann", name: "Ann", email: "ann@test.dev", username: "ann" }, { userId: "bob", name: "Bob", email: "bob@test.dev", username: "bob" }];
  const messages: ChatMessage[] = [];
  let sent = 0;
  const fetchBefore = globalThis.fetch;
  installFetch((call) => {
    const path = new URL(call.url, "http://localhost:4000").pathname;
    const body = typeof call.body === "string" ? JSON.parse(call.body) as { id: string; text: string } : undefined;
    if (path === "/api/docs/doc/chat/members") return { members };
    if (path === "/api/docs/doc/chat/read") return { success: true, unreadCount: 0 };
    if (path === "/api/docs/doc/chat" && call.method === "POST") {
      sent++;
      const message = { id: body!.id, docId: "doc", userId: "ann", userName: "Ann", text: body!.text, createdAt: Date.now(), mentions: ["bob"] };
      messages.push(message); return { message };
    }
    if (path === "/api/docs/doc/chat") return { messages, hasMore: false, unreadCount: 0 };
    return {};
  });
  const props = { docId: "doc", currentUserId: "ann", currentUserName: "Ann", role: "viewer" as const, provider: null, peers: [], setTyping: () => {}, isOnline: true, isLight: false };
  const chat = await mount(<ChatPanel {...props} />); await settle(30);
  const input = mustLabel(chat.container, "Chat message");
  await setValue(input, "Hello @bo");
  const suggestions = mustLabel(chat.container, "Mention members");
  assert.match(suggestions.textContent!, /Bob.*@bob/);
  await key(input, "Enter", { isComposing: true }); assert.equal(sent, 0, "IME confirmation must not send a chat or choose a mention");
  await key(input, "Enter");
  assert.match((input as HTMLTextAreaElement).value, /Hello @bob /);
  assert.equal(chat.container.querySelector('[role="listbox"]'), null, "choosing a member closes suggestions");
  await key(input, "Enter"); await settle(30);
  assert.equal(sent, 1); assert.match(messages[0].text, /@bob/);
  assert.ok(must(chat.container, '[title="Bob"]'), "mentions are readable in the chat bubble");
  await setValue(input, "Another line"); await key(input, "Enter", { shiftKey: true }); assert.equal(sent, 1);
  await chat.unmount();

  globalThis.fetch = fetchBefore;
  console.log("Chat mention suggestions, IME and sending: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
