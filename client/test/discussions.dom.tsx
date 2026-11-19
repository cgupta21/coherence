import "./dom-setup";
import assert from "node:assert/strict";
import React from "react";
import * as Y from "yjs";
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Collaboration from "@tiptap/extension-collaboration";
import { DiscussionHighlights, captureDiscussionAnchor, resolveDiscussionAnchor } from "../src/lib/discussionAnchors";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { DocumentDiscussions } from "../src/components/workspace/DocumentDiscussions";
import { NotificationInbox } from "../src/components/workspace/NotificationInbox";
import type { DiscussionThread, DiscussionMember, MentionNotification } from "../src/lib/api";
import { act, mount, settle, installFetch, mustLabel, click, setValue, choose, must } from "./ui";

async function main() {
  const a = new Y.Doc(), b = new Y.Doc();
  const rich = (doc: Y.Doc) => new Editor({ element: document.body.appendChild(document.createElement("div")),
    extensions: [StarterKit.configure({ undoRedo: false }), DiscussionHighlights, Collaboration.configure({ document: doc })] });
  const ea = rich(a); ea.commands.insertContent("Hello world");
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); const eb = rich(b);
  ea.commands.setTextSelection({ from: 7, to: 12 });
  const context = captureDiscussionAnchor(ea)!;
  assert.equal(context.quote, "world");
  const saved = JSON.parse(JSON.stringify(context.anchor));
  eb.commands.insertContentAt(1, "remote ");
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  const range = resolveDiscussionAnchor(ea.state, saved)!;
  assert.equal(ea.state.doc.textBetween(range.from, range.to), "world", "anchors follow concurrent edits before the selected text");
  ea.commands.setTextSelection(range);

  const provider = new SyncProvider(a, { getUrl: () => "ws://test" });
  const members: DiscussionMember[] = [{ userId: "owner", name: "Ann", email: "ann@test.dev", username: "ann" }, { userId: "peer", name: "Bob", email: "bob@test.dev", username: "bob" }];
  let threads: DiscussionThread[] = [], notifications: MentionNotification[] = [];
  let postedAnchor: unknown, read = false;
  const fetchBefore = globalThis.fetch;
  installFetch((call) => {
    const path = new URL(call.url, "http://localhost:4000").pathname;
    const payload = typeof call.body === "string" ? JSON.parse(call.body) : {};
    if (path.startsWith("/api/notifications/read")) { read = true; notifications = notifications.map((item) => ({ ...item, readAt: Date.now() })); return { ok: true }; }
    if (path.startsWith("/api/notifications")) return { notifications, hasMore: false, unreadCount: notifications.filter((item) => !item.readAt).length };
    if (call.method === "POST" && path.endsWith("/replies")) {
      const body = payload as { id: string; body: string };
      threads[0] = { ...threads[0], messages: [...threads[0].messages, { id: body.id, threadId: threads[0].id, userId: "peer", userName: "Bob", body: body.body, mentions: [], createdAt: Date.now() }] };
      return { thread: threads[0] };
    }
    if (call.method === "PATCH") { threads[0] = { ...threads[0], resolvedAt: (payload as { resolved: boolean }).resolved ? Date.now() : null }; return { thread: threads[0] }; }
    if (call.method === "POST") {
      const body = payload as { id: string; body: string; anchor: DiscussionThread["anchor"]; quote: string };
      postedAnchor = body.anchor;
      threads = [{ id: body.id, docId: "doc", userId: "owner", quote: body.quote, anchor: body.anchor, createdAt: Date.now(), resolvedAt: null, resolvedBy: null,
        messages: [{ id: body.id, threadId: body.id, userId: "owner", userName: "Ann", body: body.body, mentions: ["peer"], createdAt: Date.now() }] }];
      return { thread: threads[0] };
    }
    if (path === "/api/docs/doc/discussions") return { threads, members, hasMore: false };
    return { thread: threads[0] };
  });
  const ui = await mount(<DocumentDiscussions docId="doc" editor={ea} provider={provider} isOnline isLight={false} />);
  await settle(30);
  await click(mustLabel(ui.container, "Comment on selection"));
  assert.equal(document.activeElement, mustLabel(document, "New comment"), "opening a comment moves typing focus into the composer");
  await setValue(mustLabel(document, "New comment"), "Please review @bo");
  await settle(10);
  await click(must(document, '[role="option"]'));
  assert.match((mustLabel(document, "New comment") as HTMLTextAreaElement).value, /@bob/);
  const post = [...document.querySelectorAll("button")].find((button) => button.textContent === "Post comment")!;
  await click(post); await settle(30);
  assert.ok(postedAnchor); assert.equal(threads[0].quote, "world");
  assert.ok(ea.view.dom.querySelector("[data-discussion-id]"), "the selected text shows a discussion highlight");
  await setValue(mustLabel(document, `Reply to discussion ${threads[0].id}`), "Looks good @ann");
  await click([...document.querySelectorAll("button")].find((button) => button.textContent === "Reply")!); await settle(20);
  assert.equal(threads[0].messages.length, 2);
  await click(mustLabel(document, "Resolve discussion")); await settle(20);
  assert.equal(ea.view.dom.querySelector("[data-discussion-id]"), null, "resolving removes the active highlight");
  await choose(mustLabel(document, "Discussion filter"), "resolved");
  await click(mustLabel(document, "Reopen discussion")); await settle(20);
  assert.equal(threads[0].resolvedAt, null);
  await choose(mustLabel(document, "Discussion filter"), "open");
  const current = resolveDiscussionAnchor(eb.state, saved)!;
  await act(async () => { eb.commands.deleteRange(current); Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); });
  assert.equal(resolveDiscussionAnchor(ea.state, saved), null, "removed text never redirects the comment to unrelated text");
  await ui.unmount();

  let opened: [string, string] | undefined;
  const toasts: string[] = [];
  const inbox = await mount(<NotificationInbox isOnline isLight={false} onOpen={(doc, thread) => { opened = [doc, thread]; }} onNotify={(text) => toasts.push(text)} />);
  await settle(20);
  notifications = [{ id: "notification", docId: "doc", threadId: threads[0].id, actorName: "Ann", docTitle: "Review", body: "Please review @bob", createdAt: Date.now(), readAt: null }];
  await act(async () => { window.dispatchEvent(new Event("coherence:notifications")); }); await settle(20);
  assert.match(toasts[0], /mentioned you/);
  assert.ok(mustLabel(inbox.container, "1 unread mentions"));
  await click(mustLabel(inbox.container, "Mention notifications")); await settle(20);
  await click([...document.querySelectorAll("button")].find((button) => button.textContent?.includes("Ann") && button.textContent?.includes("mentioned you in"))!);
  await settle(20); assert.ok(read); assert.deepEqual(opened, ["doc", threads[0].id]);
  await inbox.unmount(); globalThis.fetch = fetchBefore; provider.destroy(); ea.destroy(); eb.destroy(); a.destroy(); b.destroy();
  console.log("Selected-text comments, replies, mentions, resolution, anchors and inbox: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
