import assert from "node:assert/strict";
import test from "node:test";
import { authorityPreviewBuild, authorityProductionBuild } from "../security/authority-preview";
import { workspaceEditor } from "../src/lib/anchored/format";

const approval = "sc06e-fixture";
const front = "https://synthetic-coherence-preview.vercel.app";
const back = "https://synthetic-coherence-preview.onrender.com";
const env = {
  NODE_ENV: "production",
  VERCEL_ENV: "preview",
  COHERENCE_AUTHORITY_PREVIEW: JSON.stringify({ approval, frontendOrigin: front, backendOrigin: back }),
  API_PROXY_TARGET: back,
  NEXT_PUBLIC_API_URL: "",
  NEXT_PUBLIC_WS_URL: back.replace(/^https/, "wss") + "/ws",
};

test("Vercel Preview binds exact API and WebSocket origins and defaults off", () => {
  assert.deepEqual(authorityPreviewBuild({}, back), { approval: "", origin: "" });
  assert.deepEqual(authorityPreviewBuild(env, back), { approval, origin: front });
  for (const mismatch of [
    { VERCEL_ENV: "production" },
    { VERCEL_ENV: "" },
    { NODE_ENV: "development" },
    { API_PROXY_TARGET: back + "/" },
    { NEXT_PUBLIC_API_URL: back },
    { NEXT_PUBLIC_WS_URL: "wss://different.onrender.com/ws" },
  ]) assert.throws(() => authorityPreviewBuild({ ...env, ...mismatch }, back), /\[preview\]/);
});

test("production opts in only for the exact assigned Vercel production domain and transport", () => {
  const production = {
    ...env,
    COHERENCE_AUTHORITY_PREVIEW: undefined,
    COHERENCE_AUTHORITY_PRODUCTION: env.COHERENCE_AUTHORITY_PREVIEW,
    VERCEL: "1",
    VERCEL_ENV: "production",
    VERCEL_PROJECT_PRODUCTION_URL: new URL(front).host,
  };
  assert.deepEqual(authorityProductionBuild({}, back), { approval: "", origin: "" });
  assert.deepEqual(authorityProductionBuild(production, back), { approval, origin: front });
  for (const mismatch of [
    { COHERENCE_AUTHORITY_PREVIEW: env.COHERENCE_AUTHORITY_PREVIEW },
    { VERCEL: undefined },
    { VERCEL_ENV: "preview" },
    { VERCEL_PROJECT_PRODUCTION_URL: "wrong.vercel.app" },
    { API_PROXY_TARGET: back + "/" },
    { NEXT_PUBLIC_API_URL: back },
    { NEXT_PUBLIC_WS_URL: "wss://different.onrender.com/ws" },
  ]) assert.throws(() => authorityProductionBuild({ ...production, ...mismatch }, back), /\[production\]/);
});

test("a production workspace also requires the matching approval on its exact browser origin", t => {
  const values: Record<string, string> = {
    NODE_ENV: "production",
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_APPROVAL: approval,
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_ORIGIN: front,
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_APPROVAL: "",
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_ORIGIN: "",
  };
  const original = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });
  Object.assign(process.env, values);
  const on = (origin: string) => Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin } } });
  const doc = { category: "doc", contentFormat: "anchored-slices/1", experimentalAuthority: true, authorityPreviewApproval: approval } as const;
  on("https://different.vercel.app");
  assert.equal(workspaceEditor(doc), "unavailable");
  on(front);
  assert.equal(workspaceEditor({ ...doc, authorityPreviewApproval: "different" }), "unavailable");
  assert.equal(workspaceEditor({ ...doc, experimentalAuthority: false }), "unavailable");
  assert.equal(workspaceEditor(doc), "anchored");
  assert.equal(workspaceEditor({ ...doc, category: "note" }), "anchored");
  assert.equal(workspaceEditor({ ...doc, category: "sheet" }), "unavailable");
  assert.equal(workspaceEditor({ ...doc, contentFormat: "legacy-yjs" }), "legacy");

  Object.assign(process.env, {
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_APPROVAL: "",
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_APPROVAL: approval,
    NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_ORIGIN: front,
  });
  assert.equal(workspaceEditor(doc), "unavailable");
  const production = { ...doc, authorityProductionApproval: approval };
  assert.equal(workspaceEditor(production), "anchored");
  assert.equal(workspaceEditor({ ...production, authorityProductionApproval: "another-reference" }), "unavailable");
  assert.equal(workspaceEditor({ ...production, experimentalAuthority: false }), "unavailable");
  on("https://different.vercel.app");
  assert.equal(workspaceEditor(production), "unavailable");
});
