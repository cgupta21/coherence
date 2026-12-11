import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import yjs from "yjs/package.json";
import server from "../package.json";
import { COMMAND_DOCUMENT_FORMAT } from "../src/documentFormat";
import { verifyAuthorityPackage } from "../src/authorityCompiler";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = join(root, "packaged");
const releaseFile = join(root, "authority-release.json");
const mode = process.argv[2] ?? "--verify";
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const normalized = async (path: string) => (await readFile(path, "utf8")).replace(/\r\n/g, "\n");

async function publish(path: string, bytes: Uint8Array | string) {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

async function bundledLicenses(paths: string[], locked: Record<string, { version?: string }>) {
  const folders = new Set<string>();
  for (const path of paths) {
    const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(resolve(root, path).replaceAll("\\", "/"));
    if (match) folders.add(match[1]);
  }
  const notices = [];
  for (const folder of folders) {
    const pkg = JSON.parse(await readFile(join(folder, "package.json"), "utf8"));
    const key = relative(resolve(root, "../client"), folder).replaceAll("\\", "/");
    if (locked[key]?.version !== pkg.version) throw new Error("Installed compiler dependency differs from lock: " + pkg.name);
    const licenses = (await readdir(folder)).filter(name => /^(licen[sc]e|copying|notice)(?:$|[.-])/i.test(name)).sort();
    if (!licenses.length) throw new Error("Missing license for " + pkg.name);
    const contents = await Promise.all(licenses.map(name => normalized(join(folder, name))));
    notices.push(pkg.name + " " + pkg.version + "\n\n" + contents.join("\n").trim());
  }
  if (!notices.length) throw new Error("Missing compiler dependency inventory");
  return notices.sort().join("\n\n------------------------------------------------------------\n\n") + "\n";
}

if (mode === "--write" || mode === "--check-source") {
  if ("bun@" + Bun.version !== server.packageManager) throw new Error("Use the backend's locked Bun version");
  process.chdir(root);
  const result = await Bun.build({
    entrypoints: [resolve(root, "../client/test/prototypes/sc04d/authority-compiler.ts")],
    target: "bun", format: "esm", external: ["yjs"], metafile: true,
    env: "disable", sourcemap: "none",
  });
  if (result.outputs.length !== 1 || !result.metafile) throw new Error("Expected one compiler module");
  const chunk = Object.values(result.metafile.outputs)[0];
  if (chunk.imports.some(item => !["yjs", "crypto", "node:crypto"].includes(item.path))) {
    throw new Error("Unexpected external dependency in authority package");
  }
  const bytes = new Uint8Array(await result.outputs[0].arrayBuffer());
  const sha256 = hash(bytes);
  const filename = join(output, "anchored-authority-" + sha256 + ".mjs");
  const clientLock = await normalized(resolve(root, "../client/package-lock.json"));
  const licenses = await bundledLicenses(Object.keys(chunk.inputs), JSON.parse(clientLock).packages);
  const manifest = JSON.stringify({
    abi: 1, format: COMMAND_DOCUMENT_FORMAT, bun: Bun.version, yjs: yjs.version, sha256, bytes: bytes.length,
    clientLockSha256: hash(clientLock),
    serverLockSha256: hash(await normalized(join(root, "bun.lock"))), noticesSha256: hash(licenses),
  }, null, 2) + "\n";
  if (mode === "--write") {
    await mkdir(output, { recursive: true });
    await publish(filename, bytes);
    await publish(join(output, "THIRD-PARTY-NOTICES.txt"), licenses);
    await publish(releaseFile, manifest);
  } else if (await normalized(releaseFile) !== manifest ||
      await normalized(join(output, "THIRD-PARTY-NOTICES.txt")) !== licenses || !(await readFile(filename)).equals(bytes)) {
    throw new Error("Shipped authority package differs from the reproducible build");
  }
} else if (mode !== "--verify") throw new Error("Expected --verify, --check-source or --write");

await verifyAuthorityPackage();
const manifest = JSON.parse(await readFile(releaseFile, "utf8"));
if (hash(await normalized(join(output, "THIRD-PARTY-NOTICES.txt"))) !== manifest.noticesSha256 ||
    hash(await normalized(join(root, "bun.lock"))) !== manifest.serverLockSha256) throw new Error("Authority package release inputs differ");
console.log("Verified authority ABI", manifest.abi, "SHA-256", manifest.sha256, "bytes", manifest.bytes,
  "Bun", Bun.version, "Yjs", yjs.version);
