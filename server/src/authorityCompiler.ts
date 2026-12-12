import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { Doc } from "yjs";
import yjs from "yjs/package.json";
import { COMMAND_DOCUMENT_FORMAT } from "./documentFormat";

const directory = new URL("../packaged/", import.meta.url);
const operations = ["admitAnchoredCommand", "commandHistoryEligibility", "evictCommandReplay", "openAnchoredPresence", "seedAnchoredCheckpoint",
  "validateAnchoredCheckpoint", "convertMigrationContent", "readMigrationContent"] as const;
let loading: Promise<Record<string, unknown>> | undefined;

/** Called before an enabled server takes ownership, and by the server-only build check. */
export async function verifyAuthorityPackage(): Promise<Record<string, unknown>> {
  const manifest = new URL("../authority-release.json", import.meta.url);
  if ((await stat(manifest)).size > 4096) throw new Error("Invalid authority package manifest");
  const release = JSON.parse(await readFile(manifest, "utf8"));
  if (release?.abi !== 1 || release.format !== COMMAND_DOCUMENT_FORMAT ||
      release.bun !== Bun.version || release.yjs !== yjs.version) throw new Error("Incompatible authority package");
  if (typeof release.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(release.sha256) ||
      !Number.isSafeInteger(release.bytes) || release.bytes < 1 || release.bytes > 2 * 1024 * 1024) {
    throw new Error("Invalid authority package manifest");
  }
  // The release directory is immutable while serving. A new build publishes a
  // new content-addressed file before replacing its manifest.
  const module = new URL("anchored-authority-" + release.sha256 + ".mjs", directory);
  if ((await stat(module)).size !== release.bytes ||
      createHash("sha256").update(await readFile(module)).digest("hex") !== release.sha256) {
    throw new Error("Authority package integrity check failed");
  }
  const compiler = await import(module.href);
  if (compiler.authorityAbi !== release.abi || compiler.authorityDoc !== Doc ||
      operations.some(name => typeof compiler[name] !== "function")) {
    throw new Error("Incompatible authority compiler exports or Yjs runtime");
  }
  return compiler;
}

export function loadAuthorityCompiler() {
  return loading ??= verifyAuthorityPackage();
}

export async function evictAuthorityReplay(docId?: string) {
  const loaded = await loading?.catch(() => undefined);
  const evict = loaded?.evictCommandReplay;
  if (typeof evict === "function") evict(docId);
}
