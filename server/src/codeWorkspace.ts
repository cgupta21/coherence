/**
 * Code workspace wire/storage schema. Shared by Bun and the browser without importing a
 * Yjs runtime. Legacy roots remain attached so IndexedDB drafts can still address their text.
 */
export const CODE_FORMAT = 2;
export const CODE_FORMAT_CLOSE = 4406;
export const CODE_PATHS = "codePathsV2";
export const CODE_REMOVED = "codeRemovedV2";
export const CODE_ASSETS = "codeAssetsV2";
export const LEGACY_CODE_ROOTS = ["files", "assets", "folders"] as const;
export const CODE_PATH_LIMIT = 240;

export interface AssetRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}

export interface CodeText {
  length: number;
  toString(): string;
  insert(index: number, text: string): void;
  delete(index: number, length: number): void;
}

interface CodeMap<T> extends Iterable<[string, T]> {
  get(key: string): T | undefined;
  has(key: string): boolean;
  set(key: string, value: T): unknown;
}

export interface CodeDoc<T extends CodeText> {
  getMap<V>(name: string): CodeMap<V>;
  getText(name: string): T;
}

export type CodeKind = "text" | "asset" | "folder";
export type CodeEntry = { id: string; kind: CodeKind; path: string };
const legacyId = (kind: CodeKind, path: string) => `legacy:${kind}:${path}`;
const textRoot = (id: string) => `codeTextV2:${id}`;

export function codeText<T extends CodeText>(doc: CodeDoc<T>, id: string): T {
  const prefix = "legacy:text:";
  return (id.startsWith(prefix) && doc.getMap<T>("files").get(id.slice(prefix.length))) || doc.getText(textRoot(id));
}

export function codeAsset<T extends CodeText>(doc: CodeDoc<T>, id: string): AssetRef | undefined {
  const prefix = "legacy:asset:";
  return doc.getMap<AssetRef>(CODE_ASSETS).get(id) ??
    (id.startsWith(prefix) ? doc.getMap<AssetRef>("assets").get(id.slice(prefix.length)) : undefined);
}

const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

function reserveParents(path: string, paths: Set<string>) {
  for (let parent = parentPath(path); parent; parent = parentPath(parent)) paths.add(parent);
}

/** Resolve simultaneous destination claims without destroying either entry. */
function conflictPath(path: string, reserved: Set<string>): string {
  const parent = parentPath(path);
  const name = path.slice(parent ? parent.length + 1 : 0);
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 24 ? name.slice(dot) : "";
  const stem = ext ? name.slice(0, dot) : name;
  for (let n = 1; ; n++) {
    const suffix = ` (conflict ${n})${ext}`;
    const folder = parent && parent.length + suffix.length + 2 <= CODE_PATH_LIMIT ? `${parent}/` : "";
    const candidate = folder + stem.slice(0, CODE_PATH_LIMIT - folder.length - suffix.length) + suffix;
    if (!reserved.has(candidate)) return candidate;
  }
}

/** Legacy paths are the original storage slots. Path overrides never reparent the Y.Text. */
export function codeEntries<T extends CodeText>(doc: CodeDoc<T>): CodeEntry[] {
  const paths = doc.getMap<string>(CODE_PATHS);
  const removed = doc.getMap<boolean>(CODE_REMOVED);
  const entries = new Map<string, CodeEntry>();
  const legacy = [["text", "files"], ["asset", "assets"], ["folder", "folders"]] as const;
  for (const [kind, root] of legacy) {
    for (const [path] of doc.getMap(root)) {
      const id = legacyId(kind, path);
      entries.set(id, { id, kind, path });
    }
  }
  for (const [id, path] of paths) {
    const kind = id.split(":", 3)[id.startsWith("legacy:") ? 1 : 0];
    if ((kind === "text" || kind === "asset" || kind === "folder") && typeof path === "string" && path) {
      entries.set(id, { id, kind, path });
    }
  }

  const live = [...entries.values()].filter((entry) => !removed.get(entry.id));
  live.sort((a, b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
  const implied = new Set<string>();
  for (const { path } of live) reserveParents(path, implied);
  const reserved = new Set([...implied, ...live.map(({ path }) => path)]);
  const claimed = new Set<string>();
  return live.map((entry) => {
    if (!claimed.has(entry.path) && (entry.kind === "folder" || !implied.has(entry.path))) {
      claimed.add(entry.path);
      return entry;
    }
    const path = conflictPath(entry.path, reserved);
    reserved.add(path);
    return { ...entry, path };
  });
}

export function summarizeCode<T extends CodeText>(doc: CodeDoc<T>): { text: string; count: number } {
  const files = codeEntries(doc).filter(({ kind }) => kind !== "folder");
  files.sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1);
  let body = "";
  for (const { id, kind, path } of files) {
    if (body.length > 200_000) break;
    if (kind === "text") body += `\n${path}\n${codeText(doc, id).toString()}`;
  }
  return { text: `${files.map(({ path }) => path).join("\n")}\n${body}`.slice(0, 200_000), count: files.length };
}

/** Write a minimal character diff to retain unaffected anchors. */
export function setCodeText(text: CodeText, next: string) {
  const prev = text.toString();
  if (prev === next) return;
  let start = 0;
  const min = Math.min(prev.length, next.length);
  while (start < min && prev[start] === next[start]) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--;
    endNext--;
  }
  if (endPrev > start) text.delete(start, endPrev - start);
  if (endNext > start) text.insert(start, next.slice(start, endNext));
}

/** A restore is an explicit edit to existing identities, including historical legacy files. */
export function restoreCode<T extends CodeText>(live: CodeDoc<T>, snap: CodeDoc<T>) {
  const incoming = codeEntries(snap);
  const wanted = new Set(incoming.map(({ id }) => id));
  const removed = live.getMap<boolean>(CODE_REMOVED);
  const paths = live.getMap<string>(CODE_PATHS);
  for (const { id } of codeEntries(live)) if (!wanted.has(id)) removed.set(id, true);
  for (const { id, kind, path } of incoming) {
    paths.set(id, path);
    if (removed.get(id)) removed.set(id, false);
    if (kind === "text") setCodeText(codeText(live, id), codeText(snap, id).toString());
    if (kind === "asset") {
      const asset = codeAsset(snap, id);
      if (asset) live.getMap<AssetRef>(CODE_ASSETS).set(id, asset);
    }
  }
}

