import assert from "node:assert/strict";
import { act, check, click, document, finish, key, mount, must, mustLabel, pickFiles, settle, win } from "./ui";
import React, { useState } from "react";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const navPath = require.resolve("next/navigation");
(require.cache as Record<string, unknown>)[navPath] = { id: navPath, filename: navPath, loaded: true, exports: { useRouter: () => ({ replace() {} }) } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthProvider, useAuth } = require("../src/context/AuthContext") as typeof import("../src/context/AuthContext");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AvatarPicker } = require("../src/components/profile/AvatarPicker") as typeof import("../src/components/profile/AvatarPicker");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { UserAvatar } = require("../src/components/common/UserAvatar") as typeof import("../src/components/common/UserAvatar");
import { api, ApiError, NetworkError, request, setRemoteBlocked, setUnauthorizedHandler } from "../src/lib/api";
import { DEFAULT_AVATAR, prepareAvatar } from "../src/lib/avatars";

let serverUser = { id: "avatar-user", name: "Alex", email: "alex@test.dev", bio: "", location: "", organization: "", avatar: null as string | null };
let failure = false;
let offline = false;
globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
  if (offline) throw new TypeError("Offline");
  if (init.method === "PATCH") {
    if (failure) return Response.json({ error: "Please try again" }, { status: 503 });
    serverUser = { ...serverUser, ...JSON.parse(String(init.body)) };
  }
  return Response.json({ user: serverUser });
}) as typeof fetch;
class FakeXHR {
  static latest: FakeXHR;
  withCredentials = false;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body?: Blob;
  status = 200;
  responseText = "";
  upload = { onprogress: null as ((e: { loaded: number; total: number; lengthComputable: boolean }) => void) | null, onload: null as (() => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() { FakeXHR.latest = this; }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(key: string, value: string) { this.headers[key] = value; }
  send(body: Blob) { this.body = body; }
  abort() { this.onabort?.(); }
  complete(status: number, data: unknown) { this.status = status; this.responseText = JSON.stringify(data); this.onload?.(); }
}
(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXHR;

let saved = 0;
function Harness() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return <><UserAvatar avatar={user.avatar} name={user.name} /><button onClick={() => setOpen(true)}>Change Avatar</button>
    {open && <AvatarPicker name={user.name} avatar={user.avatar} isLight={false} onClose={() => setOpen(false)} onSaved={() => saved++} />}</>;
}
const open = () => click(Array.from(document.querySelectorAll("button")).find((el) => el.textContent === "Change Avatar")!);
const dialog = () => must(document, '[role="dialog"]');
async function main() {
  let app = await mount(<AuthProvider><Harness /></AuthProvider>);
  await settle();
  await check("four characters, default selection, keyboard focus and dismissal", async () => {
    assert.ok(must<HTMLImageElement>(document, "img").src.endsWith(DEFAULT_AVATAR));
    await open();
    assert.equal(dialog().querySelectorAll('[aria-pressed]').length, 4);
    assert.equal(mustLabel(document, "Use Space Bot avatar").getAttribute("aria-pressed"), "true");
    assert.equal(document.activeElement, mustLabel(document, "Close avatar picker"));
    await key(document.activeElement!, "Tab", { shiftKey: true });
    assert.equal(document.activeElement?.textContent, "Use default avatar");
    await key(dialog(), "Escape");
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(document.activeElement?.textContent, "Change Avatar");
  });
  await check("preset persists in user context and offline identity; errors keep the picker open", async () => {
    await open();
    failure = true;
    await click(mustLabel(document, "Use Code Fox avatar"));
    await settle();
    assert.equal(must(document, '[role="alert"]').textContent, "Please try again");
    assert.equal(saved, 0);
    failure = false;
    await click(mustLabel(document, "Use Code Fox avatar"));
    await settle();
    assert.equal(saved, 1);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.ok(must<HTMLImageElement>(document, "img").src.endsWith("/avatars/code-fox.svg"));
    assert.ok(localStorage.getItem("coherence_identity")?.includes("/avatars/code-fox.svg"));
  });
  await check("picture preparation rejects invalid input, crops square and shows real upload progress", async () => {
    await assert.rejects(prepareAvatar(new File(["x"], "text.txt", { type: "text/plain" })), /Choose a/);
    await assert.rejects(prepareAvatar(new File([], "empty.png", { type: "image/png" })), /empty/);
    const originalCreate = document.createElement.bind(document);
    let crop: unknown[] = [];
    const context = { drawImage: (...args: unknown[]) => { crop = args.slice(1); } };
    document.createElement = ((tag: string, options?: ElementCreationOptions) => {
      const el = originalCreate(tag, options);
      if (tag === "canvas") {
        (el as HTMLCanvasElement).getContext = (() => context) as never;
        (el as HTMLCanvasElement).toBlob = (cb) => cb(new Blob(["prepared"], { type: "image/webp" }));
      }
      return el;
    }) as typeof document.createElement;
    let released = false;
    URL.createObjectURL = () => "blob:test-avatar";
    URL.revokeObjectURL = () => { released = true; };
    (globalThis as { Image: unknown }).Image = class {
      naturalWidth = 800; naturalHeight = 600; onload: (() => void) | null = null;
      set src(_value: string) { queueMicrotask(() => this.onload?.()); }
    };
    await open();
    await pickFiles(mustLabel(document, "Upload avatar image"), [new File(["photo"], "photo.png", { type: "image/png" })]);
    const xhr = FakeXHR.latest;
    assert.equal(xhr.method, "PUT");
    assert.ok(xhr.url.endsWith("/api/me/avatar"));
    assert.equal(xhr.headers["Content-Type"], "image/webp");
    assert.equal(xhr.withCredentials, true);
    assert.deepEqual(crop, [100, 0, 600, 600, 0, 0, 256, 256]);
    assert.equal(released, true);
    await act(async () => xhr.upload.onprogress?.({ loaded: 4, total: 8, lengthComputable: true }));
    assert.equal(must(document, '[role="progressbar"]').getAttribute("aria-valuenow"), "50");
    await key(dialog(), "Escape");
    assert.ok(dialog(), "cannot dismiss while saving");
    await act(async () => xhr.upload.onload?.());
    assert.ok(must(document, '[role="status"]').textContent?.includes("Processing"));
    serverUser = { ...serverUser, avatar: "/api/avatars/avatar-user?v=revision" };
    await act(async () => xhr.complete(200, { user: serverUser }));
    await settle();
    assert.equal(saved, 2);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.ok(must<HTMLImageElement>(document, "img").src.endsWith(serverUser.avatar!));
    document.createElement = originalCreate;
  });
  await app.unmount();
  await check("offline identity disables choices and blocks binary uploads before network calls", async () => {
    offline = true;
    app = await mount(<AuthProvider><Harness /></AuthProvider>);
    await settle();
    await open();
    assert.ok(must<HTMLButtonElement>(document, '[aria-pressed]').disabled);
    assert.ok(document.body.textContent?.includes("Connect to the internet"));
    const previous = FakeXHR.latest;
    await assert.rejects(api.uploadAvatar(new Blob(["x"], { type: "image/png" })), NetworkError);
    assert.equal(FakeXHR.latest, previous);
    await app.unmount();
    setRemoteBlocked(false);
  });
  await check("binary requests use existing HTTP errors, session expiry and timeout handling", async () => {
    let expired = false;
    setUnauthorizedHandler(() => { expired = true; });
    const pending = api.uploadAvatar(new Blob(["x"], { type: "image/png" }));
    FakeXHR.latest.complete(401, { error: "Expired" });
    await assert.rejects(pending, (e) => e instanceof ApiError && e.status === 401);
    assert.equal(expired, true);
    setUnauthorizedHandler(null);
    await assert.rejects(request("/api/me/avatar", "PUT", new Blob(["x"], { type: "image/png" }), { binary: true, timeoutMs: 5 }), NetworkError);
  });
  finish("Avatar picker and transport");
}
main().catch((e) => { console.error(e); process.exit(1); });
