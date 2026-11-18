import assert from "node:assert/strict";
import { HistoryDialog } from "../src/components/workspace/HistoryDialog";
import { act, check, click, document, finish, installFetch, key, mount, must, mustLabel, qa, settle } from "./ui";

const version = { id: "s1", name: "Before review", createdAt: Date.now(), createdBy: "Me", size: 12 };
const confirmation = () => must(document, '[role="dialog"][aria-modal="true"]:not([aria-label="Version history"])');
const props = { docId: "d1", role: "owner" as const, isLight: false, isOnline: true, onClose: () => {}, toast: () => {} };

async function main() {
  await check("delete requires confirmation; cancel keeps the version; success removes it", async () => {
    const toasts: string[] = [];
    const calls = installFetch((c) => c.method === "GET" ? { snapshots: [version] } : { ok: true });
    const m = await mount(<HistoryDialog {...props} toast={(t) => toasts.push(t)} />);
    await settle();
    await click(mustLabel(m.container, "Delete version: Before review"));
    assert.match(confirmation().textContent ?? "", /permanently removed/);
    assert.match(confirmation().textContent ?? "", /current document will stay as it is/);
    await click(must(confirmation(), "[data-cancel]"));
    assert.equal(document.activeElement, must(m.container, '[role="dialog"]'), "cancelling returns keyboard focus to history");
    assert.equal(calls.some((c) => c.method === "DELETE"), false);
    assert.equal(qa(m.container, "li").length, 1);
    await click(mustLabel(m.container, "Delete version: Before review"));
    await click(must(confirmation(), 'button[type="submit"]'));
    await settle();
    assert.equal(calls.filter((c) => c.method === "DELETE" && c.url.endsWith("/api/docs/d1/snapshots/s1")).length, 1);
    assert.equal(qa(m.container, "li").length, 0);
    assert.match(m.container.textContent ?? "", /No saved versions yet/);
    assert.match(toasts[0], /current document is unchanged/);
    await m.unmount();
  });

  await check("failed deletion retains the version and re-enables actions", async () => {
    const toasts: string[] = [];
    installFetch((c) => c.method === "GET" ? { snapshots: [version] } : { __status: 500, error: "Could not delete" });
    const m = await mount(<HistoryDialog {...props} isLight toast={(t) => toasts.push(t)} />);
    await settle();
    await click(mustLabel(m.container, "Delete version: Before review"));
    await click(must(confirmation(), 'button[type="submit"]'));
    await settle();
    assert.equal(qa(m.container, "li").length, 1);
    assert.equal(mustLabel<HTMLButtonElement>(m.container, "Delete version: Before review").disabled, false);
    assert.equal(toasts[0], "Could not delete");
    await m.unmount();
  });

  await check("editors and viewers can read history but have no version actions", async () => {
    for (const role of ["editor", "viewer"] as const) {
      installFetch(() => ({ snapshots: [version] }));
      const m = await mount(<HistoryDialog {...props} role={role} isLight />);
      await settle();
      assert.match(m.container.textContent ?? "", /Only the document owner/);
      assert.equal(qa(m.container, "li").length, 1);
      assert.equal(m.container.querySelector("form"), null);
      assert.equal(qa(m.container, 'button[aria-label^="Delete version"],button[aria-label^="Restore version"]').length, 0);
      await m.unmount();
    }
  });

  await check("offline mode disables actions and reconnect reloads history", async () => {
    const calls = installFetch(() => ({ snapshots: [version] }));
    const m = await mount(<HistoryDialog {...props} isOnline={false} />);
    await settle();
    assert.equal(calls.length, 0);
    assert.match(m.container.textContent ?? "", /You’re offline/);
    assert.equal(must<HTMLButtonElement>(m.container, 'button[type="submit"]').disabled, true);
    assert.doesNotMatch(m.container.textContent ?? "", /No saved versions yet/);
    await act(async () => m.root.render(<HistoryDialog {...props} />));
    await settle();
    assert.equal(qa(m.container, "li").length, 1);
    assert.equal(must<HTMLButtonElement>(m.container, 'button[type="submit"]').disabled, false);
    await m.unmount();
  });

  await check("failed history load offers retry instead of an empty history", async () => {
    let fail = true;
    installFetch(() => fail ? { __status: 500, error: "Unavailable" } : { snapshots: [version] });
    const m = await mount(<HistoryDialog {...props} />);
    await settle();
    assert.match(must(m.container, '[role="alert"]').textContent ?? "", /Couldn’t load/);
    assert.doesNotMatch(m.container.textContent ?? "", /No saved versions yet/);
    fail = false;
    await click(must(m.container, '[role="alert"] button'));
    await settle();
    assert.equal(qa(m.container, "li").length, 1);
    await m.unmount();
  });

  await check("keyboard focus stays inside history and Escape closes it", async () => {
    installFetch(() => ({ snapshots: [version] }));
    let closed = false;
    const m = await mount(<HistoryDialog {...props} onClose={() => { closed = true; }} />);
    await settle();
    const dialog = must(m.container, '[role="dialog"]');
    assert.equal(document.activeElement, dialog);
    const first = mustLabel(m.container, "Close version history");
    const last = mustLabel(m.container, "Delete version: Before review");
    await key(dialog, "Tab", { shiftKey: true });
    assert.equal(document.activeElement, last);
    await key(last, "Tab");
    assert.equal(document.activeElement, first);
    await key(first, "Escape");
    assert.equal(closed, true);
    await m.unmount();
  });
  finish("version history (UI)");
}
main().catch((error) => { console.error(error); process.exit(1); });
