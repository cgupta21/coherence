/** Compile the real hook as production does, then drive live presence through the collaborators panel. */
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import * as Y from "yjs";
import * as awareness from "y-protocols/awareness";
import * as sync from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { CollabState } from "../src/lib/sync/useCollabDoc";
import type { User } from "../src/lib/api";
import { DocumentMetaPanel } from "../src/components/workspace/DocumentMetaPanel";
import { ShareDialog } from "../src/components/workspace/ShareDialog";
import { DEFAULT_AVATAR } from "../src/lib/avatars";
import { act, finish, installFetch, mount, settle } from "./ui";

// Plain tsx tests do not run React Compiler and cannot detect stale memoized awareness.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const hookPath = require.resolve("../src/lib/sync/useCollabDoc");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const babel = require("next/dist/compiled/babel/core");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const compiler = require("babel-plugin-react-compiler");
const compiled = babel.transformSync(readFileSync(hookPath, "utf8"), {
  filename: hookPath, babelrc: false, configFile: false,
  parserOpts: { plugins: ["typescript"] }, plugins: [[compiler, { target: "19" }]],
}).code as string;
assert.match(compiled, /compiler-runtime/, "test must use the production compiler");
const output = ts.transpileModule(compiled, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
const hookModule = { exports: {} as { useCollabDoc: (options: { docId: string; user: User; enabled: boolean; forcedOffline: boolean }) => CollabState } };
new Function("require", "module", "exports", output)(createRequire(hookPath), hookModule, hookModule.exports);
const { useCollabDoc } = hookModule.exports;

const frame = (type: number, write: (encoder: encoding.Encoder) => void) => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return encoding.toUint8Array(encoder);
};
const serverDoc = new Y.Doc();
const serverAwareness = new awareness.Awareness(serverDoc);
serverAwareness.setLocalState(null);
const sockets: Socket[] = [];
class Socket {
  static OPEN = 1;
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: Uint8Array }) => void) | null = null;
  onclose = null;
  onerror = null;
  controlled = new Set<number>();
  constructor() { sockets.push(this); }
  receive(data: Uint8Array) { if (this.readyState === Socket.OPEN) this.onmessage?.({ data }); }
  open() {
    this.readyState = Socket.OPEN;
    this.onopen?.();
    this.receive(frame(0, (encoder) => sync.writeSyncStep1(encoder, serverDoc)));
    this.receive(frame(0, (encoder) => sync.writeSyncStep2(encoder, serverDoc)));
    this.receive(frame(1, (encoder) => encoding.writeVarUint8Array(encoder, awareness.encodeAwarenessUpdate(serverAwareness, [...serverAwareness.getStates().keys()]))));
  }
  send(data: Uint8Array) {
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === 1) {
      const update = decoding.readVarUint8Array(decoder);
      const ids = decoding.createDecoder(update);
      const count = decoding.readVarUint(ids);
      for (let i = 0; i < count; i++) {
        this.controlled.add(decoding.readVarUint(ids));
        decoding.readVarUint(ids); decoding.readVarString(ids);
      }
      awareness.applyAwarenessUpdate(serverAwareness, update, this);
      for (const socket of sockets) socket.receive(data);
    } else if (type === 3) {
      const sequence = decoding.readVarUint(decoder);
      this.receive(frame(3, (encoder) => encoding.writeVarUint(encoder, sequence)));
    }
  }
  close() {
    this.readyState = 3;
    awareness.removeAwarenessStates(serverAwareness, [...this.controlled], this);
    const update = frame(1, (encoder) => encoding.writeVarUint8Array(encoder, awareness.encodeAwarenessUpdate(serverAwareness, [...this.controlled])));
    for (const socket of sockets) socket.receive(update);
  }
}
(globalThis as { WebSocket: unknown }).WebSocket = Socket;
installFetch(() => ({ ticket: "presence-test" }));
const users = [
  { id: "presence-ann", name: "Ann", email: "ann@test.dev", bio: "", organization: "", location: "", avatar: "/avatars/pixel-cat.svg" },
  { id: "presence-bob", name: "Bob", email: "bob@test.dev", bio: "", organization: "", location: "", avatar: "/avatars/code-fox.svg" },
];
const current = new Map<string, CollabState>();
function Harness({ user, instance = user.id }: { user: User; instance?: string }) {
  const collab = useCollabDoc({ docId: "presence-document", user, enabled: true, forcedOffline: false });
  current.set(instance, collab);
  return <>
    <span data-loaded>{String(collab.hasState)}</span>
    <DocumentMetaPanel isOnline isLight={false} onToggleOnline={() => {}}
      status={collab.status} pendingLocal={collab.pendingLocal} peers={collab.peers}
      members={users.map((member) => ({ userId: member.id, name: member.name, email: member.email, avatar: member.avatar, role: "editor" }))}
      currentUserId={user.id} currentUserName={user.name} currentUserAvatar={user.avatar} activity={[]} />
  </>;
}

async function main() {
  const ann = await mount(<Harness user={users[0]} />);
  const bob = await mount(<Harness user={users[1]} />);
  await settle(80);
  assert.equal(sockets.length, 2);
  await act(async () => { for (const socket of sockets) socket.open(); });
  await settle(200);
  for (const panel of [ann, bob]) {
    assert.match(panel.container.textContent ?? "", /2 Active/, "both connected people are counted");
    assert.equal((panel.container.textContent?.match(/Online/g) ?? []).length, 2, "both users show Online");
    assert.doesNotMatch(panel.container.textContent ?? "", /Offline/);
  }
  console.log("✓ production-compiled hook shows both people Online and 2 Active");

  const image = (container: HTMLElement, name: string) => container.querySelector<HTMLImageElement>(`img[alt="${name} avatar"]`)!;
  assert.ok(image(ann.container, "Ann (You)").src.endsWith(users[0].avatar));
  assert.ok(image(ann.container, "Bob").src.endsWith(users[1].avatar));
  assert.ok(image(bob.container, "Ann").src.endsWith(users[0].avatar));
  const originalProvider = current.get(users[1].id)!.provider;
  // Change the actual user prop: the hook must broadcast it without reconnecting.
  await act(async () => bob.root.render(<Harness user={{ ...users[1], avatar: "/avatars/quest-frog.svg" }} />));
  await settle(100);
  assert.equal(current.get(users[1].id)!.provider, originalProvider);
  assert.equal(sockets.length, 2);
  assert.ok(image(ann.container, "Bob").src.endsWith("/avatars/quest-frog.svg"));
  await act(async () => bob.root.render(<Harness user={{ ...users[1], avatar: null }} />));
  await settle(100);
  assert.ok(image(ann.container, "Bob").src.endsWith(DEFAULT_AVATAR), "an explicit reset takes priority over an older member-list avatar");
  console.log("✓ chosen avatars and resets update on both devices without reconnecting");

  await act(async () => current.get(users[1].id)!.markEditing());
  assert.match(ann.container.textContent ?? "", /Editing\.\.\./, "editing updates without replacing the provider");
  await act(async () => current.get(users[1].id)!.setTyping(true));
  assert.ok(current.get(users[0].id)!.peers.some((peer) => peer.userId === users[1].id && peer.typing), "chat typing receives the latest presence");
  await act(async () => current.get(users[0].id)!.meta!.set("title", "Loaded document"));
  assert.equal(ann.container.querySelector("[data-loaded]")?.textContent, "true", "mutable document metadata also invalidates derived state");

  const bobTab = await mount(<Harness user={users[1]} instance="bob-tab" />);
  await settle(80);
  await act(async () => sockets.at(-1)!.open());
  await settle(200);
  assert.match(ann.container.textContent ?? "", /2 Active/, "two tabs for Bob count as one person");
  await bob.unmount();
  assert.match(ann.container.textContent ?? "", /2 Active/, "closing one of Bob's tabs keeps him online");
  await act(async () => current.get("bob-tab")!.provider!.setForcedOffline(true));
  assert.match(ann.container.textContent ?? "", /1 Active/);
  assert.match(ann.container.textContent ?? "", /BobOffline/);
  await act(async () => current.get("bob-tab")!.provider!.setForcedOffline(false));
  await settle();
  await act(async () => sockets.at(-1)!.open());
  await settle(200);
  assert.match(ann.container.textContent ?? "", /2 Active/, "Bob is online again after reconnect");
  await bobTab.unmount();
  assert.match(ann.container.textContent ?? "", /1 Active/);
  assert.match(ann.container.textContent ?? "", /BobOffline/, "the final disconnect updates the row");
  assert.ok(image(ann.container, "Bob").src.endsWith(users[1].avatar), "offline members show their saved profile avatar");
  console.log("✓ editing, typing, duplicate tabs, disconnect and reconnect update immediately");

  const members = users.map((member) => ({ userId: member.id, name: member.name, email: member.email, avatar: member.avatar, role: "editor" as const }));
  const compact = await mount(<DocumentMetaPanel isOnline isLight={false} collapsed onToggleOnline={() => {}}
    status="synced" pendingLocal={false} peers={[]} members={members} currentUserId={users[0].id}
    currentUserName={users[0].name} currentUserAvatar={users[0].avatar} activity={[]} />);
  assert.ok(image(compact.container, "Ann (You)").src.endsWith(users[0].avatar));
  assert.ok(image(compact.container, "Bob").src.endsWith(users[1].avatar));
  await compact.unmount();
  installFetch(() => ({ collaborators: members }));
  const sharing = await mount(<ShareDialog docId="presence-document" role="viewer" currentUserId={users[0].id}
    isLight={false} isOnline onClose={() => {}} onChanged={() => {}} toast={() => {}} />);
  await settle();
  assert.ok(image(sharing.container, "Ann").src.endsWith(users[0].avatar));
  assert.ok(image(sharing.container, "Bob").src.endsWith(users[1].avatar));
  await sharing.unmount();
  console.log("✓ compact collaborators panel and sharing dialog show chosen avatars");

  await ann.unmount();
  serverAwareness.destroy(); serverDoc.destroy();
  finish("live presence in the production UI");
}
main().catch((error) => { console.error(error); process.exit(1); });
