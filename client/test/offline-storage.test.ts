import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { documentDatabaseName, hasQuarantinedDrafts, legacyOwnerKey, legacyOwnerProof, migrateOwnedDraft } from "../src/lib/offlineDrafts";
import { commandOutboxPrefix, wipeDeletedAccount } from "../src/lib/offlineStore";
import { LegacyDraftRequiresRecovery, SyncProvider } from "../src/lib/sync/SyncProvider";

const read = async (name: string) => {
  const doc = new Y.Doc();
  const storage = await new IndexeddbPersistence(name, doc).whenSynced;
  const text = doc.getText("test").toString();
  await storage.destroy();
  doc.destroy();
  return text;
};

async function legacy(id: string, owner?: string) {
  const draft = new Y.Doc();
  const storage = await new IndexeddbPersistence("coherence-doc-" + id, draft).whenSynced;
  draft.getText("test").insert(0, "offline draft");
  if (owner) await storage.set(legacyOwnerKey, legacyOwnerProof(owner, id));
  await storage.destroy();
  draft.destroy();
}

test("unattributed databases stay quarantined for every account", async () => {
  Object.defineProperty(globalThis, "indexedDB", { value: new IDBFactory(), configurable: true });
  Object.defineProperty(globalThis, "IDBKeyRange", { value: IDBKeyRange, configurable: true });
  await legacy("shared");
  assert.equal(await migrateOwnedDraft("owner", "shared"), "quarantined");
  assert.equal(await migrateOwnedDraft("editor", "shared"), "quarantined");
  assert.equal(await hasQuarantinedDrafts(), true);
  assert.equal(await read(documentDatabaseName("owner", "shared")), "");
  assert.equal(await read(documentDatabaseName("editor", "shared")), "");
  assert.equal(await read("coherence-doc-shared"), "offline draft");
});

test("verified recovery commits once across tabs and keeps original CRDT identities", async () => {
  await legacy("verified", "owner");
  assert.equal(await migrateOwnedDraft("editor", "verified"), "quarantined");
  assert.deepEqual((await Promise.all([
    migrateOwnedDraft("owner", "verified"),
    migrateOwnedDraft("owner", "verified"),
  ])).sort(), ["already-migrated", "migrated"]);
  assert.equal(await migrateOwnedDraft("owner", "verified"), "already-migrated");
  assert.equal(await read(documentDatabaseName("owner", "verified")), "offline draft");
  assert.equal(await read(documentDatabaseName("editor", "verified")), "");
});

test("cancelled recovery is retryable and an absent legacy store is never created", async () => {
  assert.equal(await migrateOwnedDraft("owner", "absent"), "absent");
  assert.ok(!(await indexedDB.databases()).some((db) => db.name === "coherence-doc-absent"));
  await legacy("interrupted", "owner");
  const signal = AbortSignal.abort();
  assert.equal(await migrateOwnedDraft("owner", "interrupted", signal), "cancelled");
  assert.equal(await migrateOwnedDraft("owner", "interrupted"), "migrated");
  assert.equal(await read(documentDatabaseName("owner", "interrupted")), "offline draft");
});

test("account deletion wipes only that account's command outbox", async () => {
  class LocalStorage {
    getItem(key: string) { return (this as Record<string, unknown>)[key] as string ?? null; }
    setItem(key: string, value: string) { Object.defineProperty(this, key, { value, enumerable: true, configurable: true }); }
    removeItem(key: string) { Reflect.deleteProperty(this, key); }
  }
  const local = new LocalStorage();
  const session = new LocalStorage();
  const globals = { window: new EventTarget(), localStorage: local, sessionStorage: session };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  try {
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, name, { value, configurable: true });
    }
    const ours = commandOutboxPrefix("scope") + "document";
    const theirs = commandOutboxPrefix("scope:second") + "document";
    local.setItem(ours, "owned recovery");
    local.setItem(theirs, "different account");
    assert.equal(await wipeDeletedAccount("scope"), "cleared");
    assert.equal(local.getItem(ours), null);
    assert.equal(local.getItem(theirs), "different account");
  } finally {
    for (const name of Object.keys(globals)) {
      if (Object.hasOwn(previous, name)) Object.defineProperty(globalThis, name, previous[name]);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});

test("a disconnected legacy draft reopens in its original account store after migration", async () => {
  const name = documentDatabaseName("legacy-editor", "migrated-fixture");
  const first = new Y.Doc();
  const original = await new IndexeddbPersistence(name, first).whenSynced;
  first.getText("test").insert(0, "Unsent legacy copy");
  await original.destroy();
  first.destroy();
  const reopened = new Y.Doc();
  const storage = await new IndexeddbPersistence(name, reopened).whenSynced;
  const provider = new SyncProvider(reopened, { getUrl: () => { throw new LegacyDraftRequiresRecovery(); } });
  try {
    provider.connect();
    assert.equal(provider.status, "legacy-recovery");
    assert.equal(provider.pendingLocal, true);
    assert.equal(reopened.getText("test").toString(), "Unsent legacy copy");
    assert.equal(await read(documentDatabaseName("other-editor", "migrated-fixture")), "");
  } finally {
    provider.destroy();
    await storage.destroy();
    reopened.destroy();
  }
  assert.equal(await read(name), "Unsent legacy copy");
});

