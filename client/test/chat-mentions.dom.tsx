import "./dom-setup";
import React from "react";
import assert from "node:assert/strict";
import { ChatPanel } from "../src/components/workspace/ChatPanel";
import { NotificationInbox } from "../src/components/workspace/NotificationInbox";
import type { ChatMember, ChatMessage, MentionNotification } from "../src/lib/api";
import { act, mount, settle, installFetch, must, mustLabel, click, setValue, key } from "./ui";

async function main() {
  const members: ChatMember[] = [{ userId: "ann", name: "Ann", email: "ann@test.dev", username: "ann" }, { userId: "bob", name: "Bob", email: "bob@test.dev", username: "bob" }];
  let messages: ChatMessage[] = [], notifications: MentionNotification[] = [], sent = 0, read = false;
  const oldMessage: ChatMessage = { id: "old_mention", docId: "doc", userId: "bob", userName: "Bob", text: "@ann please check the old message", createdAt: 1, mentions: ["ann"] };
  const fetchBefore = globalThis.fetch;
  installFetch((call) => {
    const path = new URL(call.url, "http://localhost:4000").pathname;
    const body = typeof call.body === "string" ? JSON.parse(call.body) as { id: string; text: string } : undefined;
    if (path === "/api/docs/doc/chat/members") return { members };
    if (path === "/api/docs/doc/chat/messages/old_mention") return { message: oldMessage };
    if (path === "/api/docs/doc/chat/read") return { success: true, unreadCount: 0 };
    if (path === "/api/docs/doc/chat" && call.method === "POST") {
      sent++;
      const message = { id: body!.id, docId: "doc", userId: "ann", userName: "Ann", text: body!.text, createdAt: Date.now(), mentions: ["bob"] };
      messages.push(message); return { message };
    }
    if (path === "/api/docs/doc/chat") return { messages, hasMore: false, unreadCount: 0 };
    if (path === "/api/notifications/read") { read = true; notifications = notifications.map((item) => ({ ...item, readAt: Date.now() })); return { ok: true }; }
    if (path === "/api/notifications") return { notifications, unreadCount: notifications.filter((item) => !item.readAt).length, hasMore: false };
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

  // A notification must reveal its exact message even if the cached history
  // contains only newer messages. No gap is introduced into the conversation.
  const focused = await mount(<ChatPanel {...props} focusRequest={{ messageId: "old_mention", nonce: 1 }} />); await settle(30);
  assert.match(mustLabel(focused.container, "Mentioned message").textContent!, /please check the old message/);
  assert.match(focused.container.textContent!, /Hello @bob/, "the current conversation remains available");
  await click(mustLabel(focused.container, "Dismiss mentioned message"));
  assert.equal(focused.container.querySelector('[aria-label="Mentioned message"]'), null);
  await focused.unmount();

  let opened: [string, string] | undefined;
  const toasts: string[] = [];
  const inbox = await mount(<NotificationInbox isOnline isLight={false} onOpen={(docId, messageId) => { opened = [docId, messageId]; }} onNotify={(message) => toasts.push(message)} />);
  await settle(20);
  notifications = [{ id: "chat_notification", docId: "doc", messageId: "old_mention", actorName: "Bob", docTitle: "Project", body: oldMessage.text, createdAt: Date.now(), readAt: null }];
  await act(async () => { window.dispatchEvent(new Event("coherence:notifications")); }); await settle(20);
  assert.match(toasts[0], /Bob mentioned you/); assert.ok(mustLabel(inbox.container, "1 unread mentions"));
  await click(mustLabel(inbox.container, "Mention notifications")); await settle(20);
  await click([...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Bob") && button.textContent?.includes("mentioned you in"))!);
  await settle(20); assert.ok(read); assert.deepEqual(opened, ["doc", "old_mention"]);
  await inbox.unmount(); globalThis.fetch = fetchBefore;
  console.log("Chat mention suggestions, IME, sending, message links and notifications: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
