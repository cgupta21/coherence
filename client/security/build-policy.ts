import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

export interface BuildPolicy {
  format: 1;
  state: "collecting" | "ready";
  buildId: string;
  scriptHashes: string[];
}

export function validateBuildPolicy(value: unknown, collecting = false): BuildPolicy {
  const policy = value as BuildPolicy;
  if (!policy || policy.format !== 1 || policy.state !== (collecting ? "collecting" : "ready") ||
      !/^[a-f0-9]{32}$/.test(policy.buildId) || !Array.isArray(policy.scriptHashes) ||
      (!collecting && policy.scriptHashes.length === 0) || policy.scriptHashes.length > 130 ||
      policy.scriptHashes.some(hash => typeof hash !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(hash)) ||
      JSON.stringify([...new Set(policy.scriptHashes)].sort()) !== JSON.stringify(policy.scriptHashes)) {
    throw new Error("Invalid or incomplete CSP build policy; run the verified package build command");
  }
  return policy;
}

/** A failed or bypassed build must never start with an inline-script fallback. */
export function loadBuildPolicy(phase: string, directory: string): BuildPolicy | undefined {
  if (phase !== "phase-production-build" && phase !== "phase-production-server") return undefined;
  const collecting = phase === "phase-production-build" && process.env.COHERENCE_CSP_STAGE === "collect";
  if (phase === "phase-production-build" && !["collect", "enforce", "report"].includes(process.env.COHERENCE_CSP_STAGE || "")) {
    throw new Error("Use bun run build or npm run build: CSP requires both verified build passes");
  }
  const policy = validateBuildPolicy(JSON.parse(readFileSync(resolve(directory, "security/.generated/csp-policy.json"), "utf8")), collecting);
  if (phase === "phase-production-server") {
    const id = readFileSync(resolve(directory, ".next/BUILD_ID"), "utf8").trim();
    if (id !== policy.buildId) throw new Error("CSP policy and Next build identity differ; refusing startup");
    const verification = JSON.parse(readFileSync(resolve(directory, "security/.generated/csp-verification.json"), "utf8"));
    if (verification.buildId !== id || verification.state !== "verified" || JSON.stringify(verification.scriptHashes) !== JSON.stringify(policy.scriptHashes)) {
      throw new Error("CSP build verification is missing or incompatible; refusing startup");
    }
    const routes = JSON.parse(readFileSync(resolve(directory, ".next/routes-manifest.json"), "utf8"));
    const headers = routes.headers.flatMap((rule: { headers: { key: string; value: string }[] }) => rule.headers)
      .filter((header: { key: string }) => header.key.toLowerCase() === "content-security-policy");
    if (headers.length !== 1 || headers[0].value !== verification.headers?.csp) throw new Error("Serialized CSP headers differ from the verified build");
    if (!Array.isArray(verification.pages) || verification.pages.length === 0) throw new Error("Verified HTML inventory is missing");
    for (const page of verification.pages) {
      if (typeof page.file !== "string" || !/^server\/(?:app|pages)\/[\w./()-]+\.html$/.test(page.file) || page.file.split("/").includes("..")) throw new Error("Invalid CSP HTML inventory path");
      const digest = createHash("sha256").update(readFileSync(resolve(directory, ".next", page.file))).digest("hex");
      if (digest !== page.sha256) throw new Error("HTML differs from its verified CSP build; refusing startup");
    }
  }
  return policy;
}
