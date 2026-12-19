/** Document Chat UI tests: history, live delivery, typing indicator, links, unread counts, all 5 editor kinds, and drawers. */
import assert from "node:assert/strict";
import * as Y from "yjs";
import { SyncProvider } from "../src/lib/sync/SyncProvider";
import { identityStore } from "../src/lib/offlineStore";
import { connectSessionChat, getSessionChat, setSessionChat, sessionChatId, sessionChatRead } from "../src/lib/sessionChat";
import { TestEventSource } from "./dom-setup";
import { ChatPanel } from "../src/components/workspace/ChatPanel";
import { DocumentMetaPanel } from "../src/components/workspace/DocumentMetaPanel";
import type { DocCategory, DocumentItem } from "../src/types/workspace";
import {
  act,
  byLabel,
  click,
  document,
  finish,
  installFetch as baseInstallFetch,
  key,
  mount,
  must,
  mustLabel,
  qa,
  settle,
  setValue,
} from "./ui";

function installFetch(handler: Parameters<typeof baseInstallFetch>[0]) {
  if (typeof window !== "undefined" && window.sessionStorage) {
    window.sessionStorage.clear();
  }
  identityStore.save({ id: "u1", name: "Me", email: "me@chat.test" });
  return baseInstallFetch(handler);
}

// language packs use import() in the browser; keep a single CodeMirror copy in Node
// eslint-disable-next-line @typescript-eslint/no-require-imports
const langPath = require.resolve("../src/lib/code/languages");
(require.cache as Record<string, unknown>)[langPath] = {
  id: langPath,
  filename: langPath,
  loaded: true,
  exports: { loadLanguage: async () => null },
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DocumentEditor } = require("../src/components/workspace/DocumentEditor");

const doc = (id: string, category: DocCategory, extra: Partial<DocumentItem> = {}): DocumentItem => ({
  id,
  title: `Title ${id}`,
  category,
  workspace: "Work",
  lastEdited: "Just now",
  updatedAt: Date.now(),
  content: `content of ${id}`,
  wordCount: 3,
  tags: [],
  role: "owner",
  ownerName: "Me",
  ...extra,
});

function fakeCollab(ydoc: Y.Doc, provider: SyncProvider, id: string, title: string) {
  ydoc.getMap("meta").set("title", title);
  return {
    docId: id,
    ydoc,
    provider,
    meta: ydoc.getMap("meta"),
    status: "synced" as const,
    pendingLocal: false,
    peers: [],
    hasState: true,
    localLoaded: true,
    denied: false,
    markEditing: () => {},
    setTyping: () => {},
  };
}

async function main() {
  console.log("per-document chat (UI)");

  // 1. ChatPanel restores tab history without requesting archived messages.
  {
    const history = [
      { id: "m1", docId: "d1", userId: "u2", userName: "Alice", text: "First message", createdAt: 1000 },
      { id: "m2", docId: "d1", userId: "u1", userName: "Me", text: "Second message", createdAt: 2000 },
    ];
    const historyRequests: string[] = [];
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat/read")) return { success: true, unreadCount: 0 };
      if (c.url.includes("/api/docs/d1/chat") && !c.url.endsWith("/members")) {
        historyRequests.push(c.url);
        return { messages: [], hasMore: false, unreadCount: 0 };
      }
      return {};
    });
    setSessionChat("u1", "d1", history.map(message => ({ ...message, mentions: [], localStatus: "sent" })));

    const m = await mount(
      <ChatPanel
        docId="d1"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    const bodyText = m.container.textContent || "";
    assert.ok(bodyText.includes("First message"), "First message rendered");
    assert.ok(bodyText.includes("Second message"), "Second message rendered");
    assert.ok(bodyText.includes("Alice"), "Author Alice rendered");

    // Archived history is unavailable in temporary chat.
    const loadOlderBtn = qa<HTMLButtonElement>(m.container, "button").find((b) =>
      b.textContent?.includes("Load older messages")
    );
    assert.equal(loadOlderBtn, undefined, "Archived messages cannot be loaded");
    assert.ok(historyRequests.every(url => url.includes("after=m2")), "Only reconnect requests after the tab's known cursor are allowed");

    await m.unmount();
    console.log("  ✓ restores tab history and never requests older messages");
  }

  // 2. Sending clears input and shows the message; Enter sends; Shift+Enter inserts newline
  {
    let sentPayload: any = null;
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat/read")) return { success: true, unreadCount: 0 };
      if (c.method === "POST" && c.url.includes("/api/docs/d1/chat")) {
        sentPayload = typeof c.body === "string" ? JSON.parse(c.body) : c.body;
        return {
          message: {
            id: sentPayload?.id || "server-id",
            docId: "d1",
            userId: "u1",
            userName: "Me",
            text: sentPayload?.text || "",
            createdAt: Date.now(),
          },
        };
      }
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    let typingCalled = false;
    const m = await mount(
      <ChatPanel
        docId="d1"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {
          typingCalled = true;
        }}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    const textarea = must<HTMLTextAreaElement>(m.container, "textarea");
    await setValue(textarea, "Hello world");
    assert.ok(typingCalled, "typing indicator called on input");

    // Enter sends
    await key(textarea, "Enter", { shiftKey: false });
    await settle(50);

    assert.equal(textarea.value, "", "input cleared after send");
    assert.equal(sentPayload?.text, "Hello world", "sent payload matches");
    assert.ok(m.container.textContent?.includes("Hello world"), "optimistic message rendered");

    // Shift+Enter does not send
    sentPayload = null;
    await setValue(textarea, "Line 1");
    await key(textarea, "Enter", { shiftKey: true });
    await settle(50);
    assert.equal(sentPayload, null, "Shift+Enter did not send");

    await m.unmount();
    console.log("  ✓ sending clears input; Enter sends; Shift+Enter does not");
  }

  // 3. sending -> sent and failed -> Retry; offline notice and auto-retry on reconnect
  {
    let shouldFail = true;
    let retried = false;
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat/read")) return { success: true, unreadCount: 0 };
      if (c.method === "POST" && c.url.includes("/api/docs/d1/chat")) {
        if (shouldFail) throw new Error("network error");
        retried = true;
        const b = typeof c.body === "string" ? JSON.parse(c.body) : c.body;
        return {
          message: {
            id: b?.id || "mid",
            docId: "d1",
            userId: "u1",
            userName: "Me",
            text: b?.text || "",
            createdAt: Date.now(),
          },
        };
      }
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    const m = await mount(
      <ChatPanel
        docId="d1"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    const textarea = must<HTMLTextAreaElement>(m.container, "textarea");
    await setValue(textarea, "Message to retry");
    await key(textarea, "Enter", { shiftKey: false });
    await settle(50);

    assert.ok(m.container.textContent?.includes("Failed to send"), "shows failed state");
    const retryBtn = qa<HTMLButtonElement>(m.container, "button").find((b) => b.textContent?.includes("Retry"));
    assert.ok(retryBtn, "Retry button exists");

    // Retry succeeds
    shouldFail = false;
    await click(retryBtn);
    await settle(50);
    assert.ok(retried, "message was retried successfully");

    await m.unmount();

    // Offline notice
    const mOffline = await mount(
      <ChatPanel
        docId="d1"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={false}
        isLight={false}
      />
    );
    await settle(50);
    assert.ok(
      mOffline.container.textContent?.includes("You're offline — messages will send when you reconnect"),
      "shows offline banner"
    );
    await mOffline.unmount();

    console.log("  ✓ delivery states (sending, failed, Retry) and offline notice");
  }

  // 4. Incoming SSE message appears live and the local unread count clears.
  {
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat/read")) return { success: true, unreadCount: 0 };
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    const ydoc = new Y.Doc();
    const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });

    let unreadCount = 0;
    const stop = connectSessionChat("u1", "d1");
    const relay = TestEventSource.instances.at(-1)!;
    assert.ok(relay.url.includes("/chat/events?chatSession=" + sessionChatId("u1")));
    assert.equal(relay.options?.withCredentials, true);
    const m = await mount(
      <ChatPanel
        docId="d1"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={provider}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
        onUnreadChanged={(c) => {
          unreadCount = c;
        }}
      />
    );
    await settle(50);

    // Deliver the same event shape as the authenticated SSE relay.
    unreadCount = -1;
    await act(async () => {
      relay.message({
          type: "message",
          message: {
            id: "incoming-1",
            docId: "d1",
            userId: "u2",
            userName: "Bob",
            text: "Live message from Bob",
            createdAt: Date.now(), mentions: [],
          },
        });
    });
    await settle(50);

    assert.ok(m.container.textContent?.includes("Live message from Bob"), "incoming live message appears");
    assert.equal(unreadCount, 0, "unread count cleared while panel is open");
    assert.equal(sessionChatRead("d1", false).unreadCount, 0);

    await m.unmount();
    stop();
    assert.equal(relay.closed, true);
    provider.destroy();
    ydoc.destroy();
    console.log("  ✓ live message delivery and mark-read");
  }

  // 5. Edit own message; delete own message; owner can delete any message
  {
    let edited = false;
    let deleted = false;
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat/read")) return { success: true, unreadCount: 0 };
      if (c.method === "PATCH" && c.url.includes("/api/docs/d1/chat/msg-own")) {
        edited = true;
        return {
          message: {
            id: "msg-own",
            docId: "d1",
            userId: "u1",
            userName: "Me",
            text: "Edited text",
            createdAt: 1000,
            editedAt: 2000,
          },
        };
      }
      if (c.method === "DELETE" && c.url.includes("/api/docs/d1/chat/msg-peer")) {
        deleted = true;
        return { success: true, messageId: "msg-peer" };
      }
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });
    setSessionChat("u1", "d1", [
      { id: "msg-own", docId: "d1", userId: "u1", userName: "Me", text: "Original own", createdAt: 1000, mentions: [], localStatus: "sent" },
      { id: "msg-peer", docId: "d1", userId: "u2", userName: "Alice", text: "Peer text", createdAt: 2000, mentions: [], localStatus: "sent" },
    ]);

    const m = await mount(
      <ChatPanel
        docId="d1"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    // Edit own message
    const editBtn = mustLabel(m.container, "Edit message");
    await click(editBtn);
    await settle(20);

    const editInput = m.container.querySelector("textarea");
    assert.ok(editInput, "inline edit textarea opened");
    await setValue(editInput, "Edited text");
    const saveBtn = qa<HTMLButtonElement>(m.container, "button").find((b) => b.textContent === "Save")!;
    await click(saveBtn);
    await settle(50);
    assert.ok(edited, "PATCH called to save edit");
    assert.ok(m.container.textContent?.includes("(edited)"), "shows (edited) tag");

    // Owner deletes peer's message
    const delBtn = mustLabel(m.container, "Delete message (as owner)");
    await click(delBtn);
    await click(must(document, '[role="dialog"] [data-cancel]'));
    assert.equal(deleted, false, "cancelling keeps the message");
    await click(delBtn);
    await click(must(document, '[role="dialog"] button[type="submit"]'));
    await settle(50);
    assert.ok(deleted, "DELETE called for peer message by owner");
    assert.ok(m.container.textContent?.includes("This message was deleted"), "soft-delete text rendered");

    await m.unmount();
    console.log("  ✓ edit own message and owner delete permission");
  }

  // 6. Typing indicator displays peer typing state
  {
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    const peers = [
      { clientId: 1, userId: "u2", name: "Alice", color: "#B86B3C", editing: false, typing: true },
    ];

    const m = await mount(
      <ChatPanel
        docId="d1"
        role="editor"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={peers}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    assert.ok(m.container.textContent?.includes("Alice is typing"), "typing indicator shows Alice is typing");
    await m.unmount();
    console.log("  ✓ typing indicator");
  }

  // 7. Links are safe (http/https rendered as link with rel="noopener noreferrer")
  {
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });
    setSessionChat("u1", "d1", [{ id: "m-link", docId: "d1", userId: "u2", userName: "Alice",
      text: "Check https://example.com and http://test.org for info", createdAt: 1000, mentions: [], localStatus: "sent" }]);

    const m = await mount(
      <ChatPanel
        docId="d1"
        role="editor"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    const links = qa<HTMLAnchorElement>(m.container, "a");
    assert.equal(links.length, 2, "two links rendered");
    assert.equal(links[0].href, "https://example.com/", "first url matches");
    assert.equal(links[0].target, "_blank", "opens in new tab");
    assert.equal(links[0].rel, "noopener noreferrer", "safe rel attribute");
    assert.equal(links[1].href, "http://test.org/", "second url matches");

    await m.unmount();
    console.log("  ✓ clickable links are safe (http/https, noopener noreferrer)");
  }

  // 8. DocumentMetaPanel tabs and chat badge
  {
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    let selectedTab = "collab";
    const m = await mount(
      <DocumentMetaPanel
        docId="d1"
        role="editor"
        isOnline={true}
        isLight={false}
        collapsed={false}
        onToggleCollapse={() => {}}
        status="synced"
        peers={[]}
        members={[]}
        currentUserId="u1"
        currentUserName="Me"
        activity={[]}
        unreadCount={3}
        activeTab={selectedTab as any}
        onTabChange={(t) => {
          selectedTab = t;
        }}
      />
    );
    await settle(50);

    // Chat tab button exists with badge
    const chatTab = mustLabel(m.container, "Chat Tab");
    assert.ok(chatTab.textContent?.includes("3"), "unread badge shows count 3");

    // Switching tab
    await click(chatTab);
    assert.equal(selectedTab, "chat", "tab switched to chat");

    await m.unmount();
    console.log("  ✓ DocumentMetaPanel tab bar and unread badge");
  }

  // 9. DocumentEditor has no middle chat button; DocumentMetaPanel chat works across ALL 5 kinds
  {
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    const kinds: DocCategory[] = ["doc", "note", "code", "slides", "sheet"];

    for (const kind of kinds) {
      const ydoc = new Y.Doc();
      const provider = new SyncProvider(ydoc, { getUrl: () => "ws://127.0.0.1:1/ws" });
      const collab = fakeCollab(ydoc, provider, "d1", `Doc ${kind}`);
      const d = doc("d1", kind, { title: `Doc ${kind}`, role: "viewer" });

      const m = await mount(
        <DocumentEditor
          document={d}
          onUpdateDocument={() => {}}
          onTriggerToast={() => {}}
          isOnline={true}
          isLight={false}
          collabCollapsed={true}
          onToggleCollab={() => {}}
          focusMode={false}
          onToggleFocus={() => {}}
          collab={collab}
          currentUserId="u1"
          currentUserName="Me"
          emptyMessage="Empty"
          onMembersChanged={() => {}}
        />
      );
      await settle(50);

      // Verify no chat button in the middle between focus and collab
      const chatBtn = byLabel(m.container, "Open Chat");
      assert.equal(chatBtn, null, `No middle chat button in DocumentEditor for category '${kind}'`);
      assert.equal(byLabel(m.container, "Comments"), null, `Comments option is removed for category '${kind}'`);
      assert.equal(byLabel(m.container, "Comment on selection"), null, `Selection comments are removed for category '${kind}'`);
      assert.ok(byLabel(m.container, "Enter focus mode"), `Focus button exists for category '${kind}'`);
      assert.ok(byLabel(m.container, "Toggle Collaborators Panel"), `Collab button exists for category '${kind}'`);

      await m.unmount();

      // Verify DocumentMetaPanel renders Chat tab and ChatPanel for this kind
      const meta = await mount(
        <DocumentMetaPanel
          docId="d1"
          role="viewer"
          isOnline={true}
          isLight={false}
          collapsed={false}
          status="synced"
          peers={[]}
          members={[]}
          currentUserId="u1"
          currentUserName="Me"
          activity={[]}
          activeTab="chat"
        />
      );
      await settle(50);
      assert.ok(byLabel(meta.container, "Send Message"), `ChatPanel active in DocumentMetaPanel for '${kind}'`);
      await meta.unmount();

      provider.destroy();
      ydoc.destroy();
    }
    console.log("  ✓ No middle chat button in DocumentEditor; DocumentMetaPanel chat works for ALL five document kinds");
  }

  // 10. DocumentMetaPanel collapsed rail Chat button & viewer chat permission
  {
    installFetch((c) => {
      if (c.url.includes("/api/docs/d1/chat")) return { messages: [], hasMore: false, unreadCount: 0 };
      return {};
    });

    let tabSelected = "collab";
    let toggled = false;
    const m = await mount(
      <DocumentMetaPanel
        docId="d1"
        role="viewer"
        isOnline={true}
        isLight={false}
        collapsed={true}
        onToggleCollapse={() => {
          toggled = true;
        }}
        status="synced"
        peers={[]}
        members={[]}
        currentUserId="u1"
        currentUserName="Me"
        activity={[]}
        unreadCount={4}
        onTabChange={(t) => {
          tabSelected = t;
        }}
      />
    );
    await settle(50);

    const chatRailBtn = mustLabel(m.container, "Expand Chat Panel");
    await click(chatRailBtn);
    await settle(50);

    assert.equal(tabSelected, "chat", "collapsed rail chat button switches to chat tab");
    assert.equal(toggled, true, "collapsed rail chat button expands the panel");

    await m.unmount();
    console.log("  ✓ Collapsed rail chat button expands panel and selects chat tab");
  }

  // 11. sessionStorage temporary local chat history: persists on refresh, cleaned on new session
  {
    // Clear any previous sessionStorage
    window.sessionStorage.clear();

    let initialHistoryFetch = false;
    installFetch((c) => {
      if (c.url.includes("/api/docs/d-session/chat/read")) return { success: true, unreadCount: 0 };
      if (c.method === "GET" && (c.url.endsWith("/chat") || (c.url.includes("/chat?") && !c.url.includes("after=")))) {
        initialHistoryFetch = true;
        return { messages: [], hasMore: false, unreadCount: 0 };
      }
      if (c.method === "GET" && c.url.includes("after=")) {
        return { messages: [], hasMore: false, unreadCount: 0 };
      }
      if (c.url.includes("/api/docs/d-session/chat") && c.method === "POST") {
        const body = JSON.parse(c.body as string);
        return {
          message: {
            id: body.id || "m-session-1",
            docId: "d-session",
            userId: "u1",
            userName: "Me",
            text: body.text,
            createdAt: Date.now(),
          },
        };
      }
      return {};
    });

    // Mount in tab 1
    const m1 = await mount(
      <ChatPanel
        docId="d-session"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    // Send a message
    const input = must<HTMLTextAreaElement>(m1.container, "textarea");
    await setValue(input, "Ephemeral session message");
    await key(input, "Enter", { shiftKey: false });
    await settle(50);

    // Verify it is in sessionStorage
    const stored = window.sessionStorage.getItem("coherence_chat_v2:u1::d-session");
    assert.ok(stored, "Chat history saved to sessionStorage");
    const parsed = JSON.parse(stored!);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].text, "Ephemeral session message");
    assert.equal(getSessionChat("u1", "d-session")[0].text, "Ephemeral session message");
    const tabId = sessionChatId("u1");
    console.log("  ✓ Chat message saved into sessionStorage");

    // Unmount (simulating reload)
    await m1.unmount();

    // Reset spy
    initialHistoryFetch = false;

    // Mount again (simulating page refresh within the same browser tab)
    const mRefresh = await mount(
      <ChatPanel
        docId="d-session"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    // Verify messages restored immediately from sessionStorage without GET network call
    const refreshedText = mRefresh.container.textContent || "";
    assert.ok(refreshedText.includes("Ephemeral session message"), "Message restored from sessionStorage on page refresh");
    assert.equal(initialHistoryFetch, false, "Did not query server for initial history because sessionStorage already had chat history");
    assert.equal(sessionChatId("u1"), tabId);
    console.log("  ✓ Page refresh restores chat history from sessionStorage");
    await mRefresh.unmount();

    // Now simulate opening a new tab / clearing session storage
    window.sessionStorage.clear();
    const mNewTab = await mount(
      <ChatPanel
        docId="d-session"
        role="owner"
        currentUserId="u1"
        currentUserName="Me"
        provider={null}
        peers={[]}
        setTyping={() => {}}
        isOnline={true}
        isLight={false}
      />
    );
    await settle(50);

    const newTabText = mNewTab.container.textContent || "";
    assert.ok(!newTabText.includes("Ephemeral session message"), "New tab starts with clean session (no chat history)");
    assert.notEqual(sessionChatId("u1"), tabId);
    console.log("  ✓ Tab-session cleanup: cleared sessionStorage yields clean chat");
    await mNewTab.unmount();
  }

  console.log("\nALL CHAT UI CHECKS PASSED");
  finish("document chat (UI)");
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
