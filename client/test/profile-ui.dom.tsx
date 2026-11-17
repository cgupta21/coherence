import assert from "node:assert/strict";
import React from "react";
import { act, check, click, document, finish, installFetch, key, mount, must, mustLabel, setValue, settle, win } from "./ui";

(win as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const routes: string[] = [];
// eslint-disable-next-line @typescript-eslint/no-require-imports
const navPath = require.resolve("next/navigation");
(require.cache as Record<string, unknown>)[navPath] = { id: navPath, filename: navPath, loaded: true, exports: { useRouter: () => ({ replace: (url: string) => routes.push(url) }) } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Page = require("../src/app/profile/page").default;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AuthProvider } = require("../src/context/AuthContext");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ThemeProvider } = require("../src/context/ThemeContext");
let user = { id: "profile-user", name: "Alex", email: "alex@example.dev", avatar: null, bio: "", location: "", organization: "" };
let failSave = true;
const calls = installFetch((call) => {
  if (call.method === "PATCH") {
    if (failSave) return { __status: 503, error: "Save unavailable" };
    user = { ...user, ...JSON.parse(String(call.body)) };
  }
  return { user };
});
async function main() {
  const app = await mount(<ThemeProvider><AuthProvider><Page /></AuthProvider></ThemeProvider>);
  await settle();
  await check("redesigned settings sections and labeled fields retain all account controls", () => {
    assert.equal(must(document, "h1").textContent, "Profile & Settings");
    assert.equal(document.querySelectorAll('nav[aria-label="Settings sections"] a').length, 3);
    assert.equal(must<HTMLInputElement>(document, "#profile-email").readOnly, true);
    assert.ok(mustLabel<HTMLButtonElement>(document, "Change Avatar"));
    assert.ok(Array.from(document.querySelectorAll("button")).some((button) => button.textContent === "Sign out"));
    assert.equal(must<HTMLButtonElement>(document, 'button[type="submit"]').disabled, true);
  });
  await check("profile save failures preserve drafts, retry updates the profile, duplicate saves are disabled", async () => {
    const input = must<HTMLInputElement>(document, "#profile-name");
    await setValue(input, "Alex Developer");
    const submit = must<HTMLButtonElement>(document, 'button[type="submit"]');
    assert.equal(submit.disabled, false);
    await act(async () => input.closest("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    assert.equal(must(document, '[role="alert"]').textContent, "Save unavailable");
    assert.equal(input.value, "Alex Developer");
    failSave = false;
    await act(async () => input.closest("form")!.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true })));
    await settle();
    assert.equal(submit.disabled, true);
    assert.equal(user.name, "Alex Developer");
    assert.equal(calls.filter((call) => call.method === "PATCH").length, 2);
  });
  await check("avatar dialog preserves draft fields and theme choices remain interactive", async () => {
    await setValue(must(document, "#profile-bio"), "An unsaved idea");
    await click(mustLabel(document, "Change Avatar"));
    failSave = false;
    await click(mustLabel(document, "Use Quest Frog avatar"));
    await settle();
    assert.equal(must<HTMLTextAreaElement>(document, "#profile-bio").value, "An unsaved idea");
    await click(mustLabel(document, "Light theme"));
    assert.equal(mustLabel(document, "Light theme").getAttribute("aria-pressed"), "true");
  });
  await check("clearing local data still requires the custom confirmation and cancellation is safe", async () => {
    localStorage.setItem("coherence_doc_cache", "keep me");
    await click(Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "Clear local data")!);
    const dialog = must(document, '[role="dialog"]');
    assert.ok(dialog.textContent?.includes("Unsynced") || dialog.textContent?.includes("not synced"));
    await key(dialog, "Escape");
    assert.equal(localStorage.getItem("coherence_doc_cache"), "keep me");
  });
  await app.unmount();
  finish("Profile settings");
}
main().catch((error) => { console.error(error); process.exit(1); });
