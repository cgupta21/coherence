import * as Y from "yjs";
import { strToU8, zipSync } from "fflate";

/**
 * A code workspace is one shared Y.Doc:
 *   files:   Y.Map<Y.Text>   path -> file contents ("src/main.c")
 *   folders: Y.Map<boolean>  explicit (possibly empty) folders ("src/utils")
 *   assets:  Y.Map<AssetRef> non-text files (images, video, PDF…) kept on the server; the map stores { id, name, mime, size }
 * Folders that only exist because a file lives in them are implied by the file paths.
 */
export const FILES = "files";
export const FOLDERS = "folders";
export const ASSETS = "assets";
export const LOCAL = "local-edit";

export const getFiles = (doc: Y.Doc) => doc.getMap<Y.Text>(FILES);
export const getFolders = (doc: Y.Doc) => doc.getMap<boolean>(FOLDERS);

export interface AssetRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export const getAssets = (doc: Y.Doc) => doc.getMap<AssetRef>(ASSETS);

export const LIMITS = {
  maxFiles: 400,
  maxFileBytes: 400 * 1024,
  maxTotalBytes: 4 * 1024 * 1024,
  maxAssets: 200,
  maxAssetBytes: 25 * 1024 * 1024,
  maxPathLength: 240,
};

const SKIP_DIRS = new Set([
  "node_modules", ".git", ".next", ".nuxt", "dist", "build", "out", "target", "__pycache__",
  ".venv", "venv", "env", ".idea", ".gradle", "coverage", ".cache", ".turbo", ".svn", ".hg",
]);
export const isBinaryExt = (path: string) => BINARY_EXT.has(extOf(path));
const SKIP_FILES = new Set([".ds_store", "thumbs.db", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb", "pnpm-lock.yaml"]);
const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "ico", "bmp", "tiff", "svgz", "pdf", "zip", "gz", "tgz", "tar", "rar", "7z",
  "exe", "dll", "so", "dylib", "class", "jar", "o", "obj", "a", "lib", "bin", "mp3", "mp4", "mov", "avi", "mkv",
  "wav", "ogg", "flac", "woff", "woff2", "ttf", "otf", "eot", "pyc", "db", "sqlite", "sqlite3", "psd", "iso",
]);

/** Make a user-typed or uploaded path safe and canonical ("a\\b//c.txt" -> "a/b/c.txt"). Returns null if unusable. */
export function normalizePath(input: string): string | null {
  const parts = input
    .replace(/\\/g, "/")
    .split("/")
    .map((p) => p.trim())
    .filter((p) => p && p !== ".");
  if (!parts.length || parts.some((p) => p === ".." || /[\u0000-\u001f<>:"|?*]/.test(p))) return null;
  const path = parts.join("/");
  return path.length > LIMITS.maxPathLength ? null : path;
}

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const extOf = (path: string) => {
  const b = baseName(path);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i + 1).toLowerCase() : "";
};

// ---------- tree ----------
export interface TreeNode {
  name: string;
  path: string;
  type: "file" | "folder";
  children: TreeNode[];
}

export function buildTree(filePaths: string[], folderPaths: string[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", type: "folder", children: [] };
  const folders = new Map<string, TreeNode>([["", root]]);
  const ensureFolder = (path: string): TreeNode => {
    const hit = folders.get(path);
    if (hit) return hit;
    const node: TreeNode = { name: baseName(path), path, type: "folder", children: [] };
    folders.set(path, node);
    ensureFolder(parentOf(path)).children.push(node);
    return node;
  };
  folderPaths.forEach(ensureFolder);
  for (const p of filePaths) {
    ensureFolder(parentOf(p)).children.push({ name: baseName(p), path: p, type: "file", children: [] });
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === "folder" ? -1 : 1));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

// ---------- language ----------
export type Lang =
  | "javascript" | "typescript" | "jsx" | "tsx" | "python" | "cpp" | "java" | "html" | "css" | "json"
  | "markdown" | "rust" | "go" | "php" | "sql" | "yaml" | "xml" | "plain";

const EXT_LANG: Record<string, Lang> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
  py: "python", c: "cpp", h: "cpp", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", ino: "cpp",
  java: "java", html: "html", htm: "html", css: "css", scss: "css", json: "json", md: "markdown",
  markdown: "markdown", rs: "rust", go: "go", php: "php", sql: "sql", yml: "yaml", yaml: "yaml",
  xml: "xml", svg: "xml",
};
export const langFromPath = (path: string): Lang => EXT_LANG[extOf(path)] ?? "plain";
export const LANG_LABEL: Record<Lang, string> = {
  javascript: "JavaScript", typescript: "TypeScript", jsx: "JSX", tsx: "TSX", python: "Python", cpp: "C / C++",
  java: "Java", html: "HTML", css: "CSS", json: "JSON", markdown: "Markdown", rust: "Rust", go: "Go",
  php: "PHP", sql: "SQL", yaml: "YAML", xml: "XML", plain: "Plain text",
};

// ---------- editing helpers ----------
/** Write `next` into a Y.Text as a minimal diff, so concurrent edits by friends still merge. */
export function setYText(text: Y.Text, next: string) {
  const prev = text.toString();
  if (prev === next) return;
  let start = 0;
  const min = Math.min(prev.length, next.length);
  while (start < min && prev[start] === next[start]) start++;
  let ep = prev.length;
  let en = next.length;
  while (ep > start && en > start && prev[ep - 1] === next[en - 1]) {
    ep--;
    en--;
  }
  if (ep > start) text.delete(start, ep - start);
  if (en > start) text.insert(start, next.slice(start, en));
}

export function listPaths(doc: Y.Doc) {
  return {
    files: [...getFiles(doc).keys()].sort(),
    assets: [...getAssets(doc).keys()].sort(),
    folders: [...getFolders(doc).keys()].sort(),
  };
}

export function fileExists(doc: Y.Doc, path: string) {
  return getFiles(doc).has(path);
}
export function assetExists(doc: Y.Doc, path: string) {
  return getAssets(doc).has(path);
}
export function folderExists(doc: Y.Doc, path: string) {
  const prefix = path + "/";
  return (
    getFolders(doc).has(path) ||
    [...getFiles(doc).keys(), ...getAssets(doc).keys()].some((p) => p.startsWith(prefix))
  );
}
/** Is this exact path already a file, an asset or a folder? */
export const pathTaken = (doc: Y.Doc, path: string) => fileExists(doc, path) || assetExists(doc, path) || folderExists(doc, path);

export function createFile(doc: Y.Doc, path: string, content = ""): string | null {
  const clean = normalizePath(path);
  if (!clean) return "That name isn't allowed";
  if (pathTaken(doc, clean)) return "A file or folder with that name already exists";
  if (getFiles(doc).size + getAssets(doc).size >= LIMITS.maxFiles) return `A workspace can hold up to ${LIMITS.maxFiles} files`;
  doc.transact(() => getFiles(doc).set(clean, new Y.Text(content)), LOCAL);
  return null;
}

export function createFolder(doc: Y.Doc, path: string): string | null {
  const clean = normalizePath(path);
  if (!clean) return "That name isn't allowed";
  if (pathTaken(doc, clean)) return "A file or folder with that name already exists";
  doc.transact(() => getFolders(doc).set(clean, true), LOCAL);
  return null;
}

export function deletePath(doc: Y.Doc, path: string) {
  const files = getFiles(doc);
  const assets = getAssets(doc);
  const folders = getFolders(doc);
  const prefix = path + "/";
  doc.transact(() => {
    files.delete(path);
    for (const k of [...files.keys()]) if (k.startsWith(prefix)) files.delete(k);
    assets.delete(path);
    for (const k of [...assets.keys()]) if (k.startsWith(prefix)) assets.delete(k);
    folders.delete(path);
    for (const k of [...folders.keys()]) if (k.startsWith(prefix)) folders.delete(k);
  }, LOCAL);
}

/** Rename/move a file or folder (and everything inside it). Returns an error message or null. */
export function renamePath(doc: Y.Doc, from: string, toRaw: string): string | null {
  const to = normalizePath(toRaw);
  if (!to) return "That name isn't allowed";
  if (to === from) return null;
  if (to.startsWith(from + "/")) return "A folder can't be moved into itself";
  if (pathTaken(doc, to)) return "A file or folder with that name already exists";
  const files = getFiles(doc);
  const assets = getAssets(doc);
  const folders = getFolders(doc);
  const prefix = from + "/";
  doc.transact(() => {
    const moveAsset = (old: string, neu: string) => {
      const a = assets.get(old);
      if (!a) return;
      assets.set(neu, { ...a, name: baseName(neu) });
      assets.delete(old);
    };
    if (assets.has(from)) moveAsset(from, to);
    for (const k of [...assets.keys()]) if (k.startsWith(prefix)) moveAsset(k, to + k.slice(from.length));
    const moveFile = (old: string, neu: string) => {
      const t = files.get(old);
      if (!t) return;
      files.set(neu, new Y.Text(t.toString()));
      files.delete(old);
    };
    if (files.has(from)) moveFile(from, to);
    for (const k of [...files.keys()]) if (k.startsWith(prefix)) moveFile(k, to + k.slice(from.length));
    if (folders.has(from)) {
      folders.delete(from);
      folders.set(to, true);
    }
    for (const k of [...folders.keys()]) {
      if (k.startsWith(prefix)) {
        folders.delete(k);
        folders.set(to + k.slice(from.length), true);
      }
    }
  }, LOCAL);
  return null;
}

// ---------- upload ----------
export interface UploadEntry {
  /** path relative to the workspace root (for a folder upload: webkitRelativePath) */
  path: string;
  file: File;
}
export interface ImportResult {
  added: number;
  updated: number;
  /** pictures, video, PDFs… stored as assets */
  assetsAdded: number;
  skipped: { path: string; reason: string }[];
}
/** Sends non-text files to the server. Returns one result per item, in order. */
export type AssetUploader = (items: { path: string; file: File }[]) => Promise<(AssetRef | Error)[]>;

export const isSkippedDir = (name: string) => SKIP_DIRS.has(name.toLowerCase());

/** Folders and generated files we never import (node_modules, .git, lock files…). */
export function skipReason(path: string): string | null {
  const parts = path.split("/");
  const dir = parts.slice(0, -1).find((d) => SKIP_DIRS.has(d.toLowerCase()));
  if (dir) return `inside ${dir}/`;
  if (SKIP_FILES.has(parts[parts.length - 1].toLowerCase())) return "generated file";
  return null;
}

/** Text goes into the editor; pictures, video, PDFs and anything binary or very large become assets. */
export const isAssetCandidate = (path: string, size: number) => BINARY_EXT.has(extOf(path)) || size > LIMITS.maxFileBytes;

export async function importFiles(doc: Y.Doc, entries: UploadEntry[], upload?: AssetUploader): Promise<ImportResult> {
  const files = getFiles(doc);
  const assets = getAssets(doc);
  const result: ImportResult = { added: 0, updated: 0, assetsAdded: 0, skipped: [] };
  const staged: { path: string; text: string }[] = [];
  const stagedAssets: { path: string; file: File }[] = [];
  let textTotal = 0;
  let assetTotal = 0;
  const seen = new Set<string>();
  const taken = () => files.size + assets.size;

  for (const e of entries) {
    const path = normalizePath(e.path);
    if (!path) {
      result.skipped.push({ path: e.path, reason: "invalid name" });
      continue;
    }
    const why = skipReason(path);
    if (why) {
      result.skipped.push({ path, reason: why });
      continue;
    }
    if (seen.has(path)) continue;
    seen.add(path);

    let asBinary = isAssetCandidate(path, e.file.size);
    let text = "";
    if (!asBinary) {
      if (textTotal + e.file.size > LIMITS.maxTotalBytes) {
        result.skipped.push({ path, reason: "workspace text limit reached" });
        continue;
      }
      text = (await e.file.text()).replace(/\r\n?/g, "\n"); // one line-ending style everywhere
      if (text.includes("\u0000")) asBinary = true; // looks like text but is binary
    }

    const isNew = !files.has(path) && !assets.has(path);
    if (isNew && taken() + staged.length + stagedAssets.length >= LIMITS.maxFiles) {
      result.skipped.push({ path, reason: `limit of ${LIMITS.maxFiles} files reached` });
      continue;
    }
    if (asBinary) {
      if (!upload) result.skipped.push({ path, reason: "needs a connection" });
      else if (e.file.size > LIMITS.maxAssetBytes) result.skipped.push({ path, reason: `larger than ${LIMITS.maxAssetBytes / 1024 / 1024} MB` });
      else if (e.file.size === 0) result.skipped.push({ path, reason: "empty file" });
      else if (assets.size + stagedAssets.length >= LIMITS.maxAssets) result.skipped.push({ path, reason: `limit of ${LIMITS.maxAssets} assets reached` });
      else {
        assetTotal += e.file.size;
        stagedAssets.push({ path, file: e.file });
      }
    } else {
      textTotal += e.file.size;
      staged.push({ path, text });
    }
  }

  // upload binaries first (network), then apply everything in one transaction
  const uploaded: { path: string; ref: AssetRef }[] = [];
  if (stagedAssets.length && upload) {
    const results = await upload(stagedAssets);
    results.forEach((r, i) => {
      if (r instanceof Error) result.skipped.push({ path: stagedAssets[i].path, reason: r.message });
      else uploaded.push({ path: stagedAssets[i].path, ref: r });
    });
  }
  void assetTotal;

  doc.transact(() => {
    for (const s of staged) {
      const existing = files.get(s.path);
      if (assets.has(s.path)) assets.delete(s.path); // a text file replaces an asset with the same name
      if (existing) {
        setYText(existing, s.text);
        result.updated++;
      } else {
        files.set(s.path, new Y.Text(s.text));
        result.added++;
      }
    }
    for (const u of uploaded) {
      if (files.has(u.path)) files.delete(u.path);
      if (assets.has(u.path)) result.updated++;
      else result.assetsAdded++;
      assets.set(u.path, { ...u.ref, name: baseName(u.path) });
    }
  }, LOCAL);
  return result;
}

// ---------- summary + export ----------
/** Same idea as the server's summary: file list + contents for search/preview, and a file count. */
export function summarizeFiles(doc: Y.Doc): { text: string; count: number } {
  const files = getFiles(doc);
  const textPaths = [...files.keys()].sort();
  const all = [...textPaths, ...getAssets(doc).keys()].sort();
  let body = "";
  for (const p of textPaths) {
    if (body.length > 200_000) break;
    body += `\n${p}\n${files.get(p)?.toString() ?? ""}`;
  }
  return { text: `${all.join("\n")}\n${body}`.slice(0, 200_000), count: all.length };
}

/** Whole project as a ZIP. Assets are downloaded through `fetchAsset` (skipped if it isn't given or fails). */
export async function zipProject(
  doc: Y.Doc,
  fetchAsset?: (ref: AssetRef) => Promise<Uint8Array>
): Promise<{ data: Uint8Array; missing: string[] }> {
  const entries: Record<string, Uint8Array> = {};
  const missing: string[] = [];
  getFiles(doc).forEach((t, path) => {
    entries[path] = strToU8(t.toString());
  });
  for (const [path, ref] of getAssets(doc)) {
    try {
      if (!fetchAsset) throw new Error("no connection");
      entries[path] = await fetchAsset(ref);
    } catch {
      missing.push(path);
    }
  }
  // explicit empty folders become zero-byte "dir/" entries
  getFolders(doc).forEach((_v, path) => {
    const prefix = path + "/";
    if (![...Object.keys(entries)].some((k) => k.startsWith(prefix))) entries[prefix] = new Uint8Array();
  });
  return { data: zipSync(entries, { level: 6 }), missing };
}
