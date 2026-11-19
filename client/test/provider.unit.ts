import assert from "node:assert/strict";
import * as Y from "yjs";
import * as sync from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { SyncProvider } from "../src/lib/sync/SyncProvider";

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
class Socket {
  readyState = 0;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: Uint8Array }) => void) | null = null;
  onerror = null;
  sent: Uint8Array[] = [];
  send(data: Uint8Array) { this.sent.push(data); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(data: Uint8Array) { this.onmessage?.({ data }); }
}
const frame = (type: number, write: (e: encoding.Encoder) => void) => {
  const enc = encoding.createEncoder(); encoding.writeVarUint(enc, type); write(enc); return encoding.toUint8Array(enc);
};
const acks = (socket: Socket) => socket.sent.flatMap((data) => {
  const d = decoding.createDecoder(data);
  return decoding.readVarUint(d) === 3 ? [decoding.readVarUint(d)] : [];
});

async function main() {
  const doc = new Y.Doc();
  const urls: ((url: string) => void)[] = [];
  const sockets: Socket[] = [];
  const p = new SyncProvider(doc, {
    getUrl: () => new Promise((resolve) => urls.push(resolve)),
    createSocket: () => { const s = new Socket(); sockets.push(s); return s as unknown as WebSocket; },
  });
  p.connect();
  p.setForcedOffline(true); p.setForcedOffline(false);
  urls[1]("ws://new"); await tick();
  urls[0]("ws://stale"); await tick();
  assert.equal(sockets.length, 1, "stale ticket cannot open a second socket");
  const socket = sockets[0]; socket.open();
  const server = new Y.Doc();
  // Receiving the server's state does not prove that it has received our state.
  doc.getText("text").insert(0, "offline");
  socket.receive(frame(0, (e) => sync.writeSyncStep2(e, server)));
  await tick(180);
  assert.equal(p.status, "syncing"); assert.equal(p.pendingLocal, true);
  assert.equal(acks(socket).length, 0);
  socket.receive(frame(0, (e) => sync.writeSyncStep1(e, server)));
  await tick(180);
  const first = acks(socket)[0]; assert.ok(first);
  doc.getText("text").insert(doc.getText("text").length, " later");
  socket.receive(frame(3, (e) => encoding.writeVarUint(e, first)));
  assert.equal(p.pendingLocal, true, "an older acknowledgement cannot clear newer edits");
  await tick(180);
  socket.receive(frame(3, (e) => encoding.writeVarUint(e, acks(socket).at(-1)!)));
  assert.equal(p.status, "synced"); assert.equal(p.pendingLocal, false);

  doc.getText("text").insert(0, "unaccepted ");
  await tick(180);
  socket.receive(frame(3, (e) => {
    encoding.writeVarUint(e, acks(socket).at(-1)!);
    encoding.writeVarUint(e, 0);
  }));
  assert.equal(p.pendingLocal, true, "a read-only rejection cannot discard unsent edits");
  assert.equal(p.status, "syncing");

  let flushed = false;
  p.onBeforeRemoteUpdate(() => {
    doc.getText("text").insert(doc.getText("text").length, " native");
    flushed = true;
  });
  socket.receive(frame(0, (e) => sync.writeUpdate(e, Y.encodeStateAsUpdate(server))));
  assert.ok(flushed); assert.equal(p.pendingLocal, true, "flushed input retains its local origin");
  const holdA = p.holdRemoteUpdates(), holdB = p.holdRemoteUpdates();
  server.getText("composition").insert(0, "first");
  socket.receive(frame(0, (e) => sync.writeUpdate(e, Y.encodeStateAsUpdate(server))));
  server.getText("composition").insert(5, " second");
  socket.receive(frame(0, (e) => sync.writeUpdate(e, Y.encodeStateAsUpdate(server))));
  assert.equal(doc.getText("composition").toString(), "", "remote rendering waits for native composition");
  let chat = false;
  p.onChat(() => { chat = true; });
  socket.receive(frame(2, (e) => encoding.writeVarString(e, JSON.stringify({ type: "message" }))));
  assert.ok(chat, "composition does not pause chat");
  holdA(); holdA();
  assert.equal(doc.getText("composition").toString(), "", "every active composition must finish");
  holdB();
  assert.equal(doc.getText("composition").toString(), "first second", "queued edits replay in order");
  const staleHold = p.holdRemoteUpdates();
  server.getText("composition").insert(0, "stale ");
  socket.receive(frame(0, (e) => sync.writeUpdate(e, Y.encodeStateAsUpdate(server))));
  const staleMessage = socket.onmessage!;
  p.setForcedOffline(true);
  staleHold();
  assert.equal(doc.getText("composition").toString(), "first second", "closed sockets cannot replay deferred frames");
  staleMessage({ data: frame(3, (e) => encoding.writeVarUint(e, first)) });
  assert.equal(p.status, "offline"); assert.equal(p.pendingLocal, true);
  p.destroy(); doc.destroy(); server.destroy();
  console.log("Provider stale connections, two-way handshake, durable acknowledgements and pending input: ALL PASSED");
}
main().catch((error) => { console.error(error); process.exit(1); });
