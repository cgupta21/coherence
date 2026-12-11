import * as Y from "yjs";

const PREFIX = "coherence-account-v2:";
const LEGACY_PREFIX = "coherence-doc-";
export const legacyOwnerKey = "coherenceVerifiedDraftOwnerV2";
export const legacyOwnerProof = (account: string, document: string) => JSON.stringify([account, document]);
export const documentDatabaseName = (account: string, document: string) =>
  documentDatabasePrefix(account) + encodeURIComponent(document);
export const documentDatabasePrefix = (account: string) => PREFIX + encodeURIComponent(account) + ":";

function openDocument(name: string, create: boolean): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    let absent = false;
    request.onupgradeneeded = () => {
      if (!create) {
        absent = true;
        request.transaction?.abort();
        return;
      }
      request.result.createObjectStore("updates", { autoIncrement: true });
      request.result.createObjectStore("custom");
    };
    request.onerror = () => absent ? resolve(null) : reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function value<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export type MigrationResult = "absent" | "quarantined" | "migrated" | "already-migrated" | "cancelled";

/**
 * Document IDs and cached roles are not ownership evidence. Legacy builds never
 * wrote this marker. Only a separately verified local recovery copy can carry it.
 * Unattributed databases remain untouched and are never bound to an active editor.
 */
export async function migrateOwnedDraft(account: string, document: string, signal?: AbortSignal): Promise<MigrationResult> {
  if (signal?.aborted) return "cancelled";
  const legacy = await openDocument(LEGACY_PREFIX + document, false);
  if (!legacy) return "absent";
  let update: Uint8Array;
  try {
    if (!legacy.objectStoreNames.contains("custom") || !legacy.objectStoreNames.contains("updates")) return "quarantined";
    const read = legacy.transaction(["custom", "updates"], "readonly");
    const owner = await value(read.objectStore("custom").get(legacyOwnerKey));
    if (owner !== legacyOwnerProof(account, document)) return "quarantined";
    const updates = await value(read.objectStore("updates").getAll()) as Uint8Array[];
    update = Y.mergeUpdates(updates);
  } finally { legacy.close(); }

  if (signal?.aborted) return "cancelled";
  const scoped = await openDocument(documentDatabaseName(account, document), true);
  if (!scoped) throw new Error("Could not open the account draft");
  try {
    if (signal?.aborted) return "cancelled";
    return await new Promise<MigrationResult>((resolve, reject) => {
      const tx = scoped.transaction(["custom", "updates"], "readwrite");
      const custom = tx.objectStore("custom");
      const check = custom.get("coherenceLegacyImportV2");
      let result: MigrationResult = "already-migrated";
      const abort = () => tx.abort();
      signal?.addEventListener("abort", abort, { once: true });
      check.onsuccess = () => {
        if (check.result) return;
        tx.objectStore("updates").add(update);
        custom.put(true, "coherenceLegacyImportV2");
        result = "migrated";
      };
      tx.oncomplete = () => { signal?.removeEventListener("abort", abort); resolve(result); };
      tx.onabort = () => {
        signal?.removeEventListener("abort", abort);
        if (signal?.aborted) resolve("cancelled");
        else reject(tx.error ?? new Error("Could not commit the legacy draft"));
      };
    });
  } finally { scoped.close(); }
}

export async function hasQuarantinedDrafts() {
  return (await indexedDB.databases()).some(({ name }) => name?.startsWith(LEGACY_PREFIX));
}

export async function ownedDraftDatabases(account: string) {
  const names: string[] = [];
  for (const { name } of await indexedDB.databases()) {
    if (!name) continue;
    if (name.startsWith(documentDatabasePrefix(account))) names.push(name);
    if (!name.startsWith(LEGACY_PREFIX)) continue;
    const db = await openDocument(name, false);
    if (!db) continue;
    try {
      if (!db.objectStoreNames.contains("custom")) continue;
      const owner = await value(db.transaction("custom").objectStore("custom").get(legacyOwnerKey));
      if (owner === legacyOwnerProof(account, name.slice(LEGACY_PREFIX.length))) names.push(name);
    } finally { db.close(); }
  }
  return names;
}

export async function readOwnedLegacyDraft(account: string, docId: string) {
  const db = await openDocument(documentDatabaseName(account, docId), false);
  if (!db) return null;
  try {
    if (!db.objectStoreNames.contains("updates")) return null;
    const updates: Uint8Array[] = await value(db.transaction("updates", "readonly").objectStore("updates").getAll());
    return updates.length ? Y.mergeUpdates(updates) : null;
  } finally { db.close(); }
}

