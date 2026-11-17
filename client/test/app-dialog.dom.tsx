import assert from "node:assert/strict";
import { useAppDialog } from "../src/components/common/AppDialog";
import { act, check, click, document, finish, key, mount, must, setValue, win } from "./ui";

function Harness({ results }: { results: (boolean | string | null)[] }) {
  const { confirmDialog, promptDialog, showMessage, dialog } = useAppDialog(false);
  return <>
    <button onClick={async () => results.push(await confirmDialog({ title: "Delete?", description: "Remove this item?", danger: true }))}>Confirm</button>
    <button onClick={async () => results.push(await promptDialog({ title: "Avatar", description: "Leave empty to remove.", inputLabel: "Image URL", defaultValue: "https://example.com/avatar.png", allowEmpty: true, inputType: "url" }))}>Prompt</button>
    <button onClick={async () => { await showMessage({ title: "Could not save", description: "Try again." }); results.push(true); }}>Message</button>
    {dialog}
  </>;
}

async function main() {
  await check("confirmation traps focus, cancels on backdrop, and restores focus", async () => {
    const results: (boolean | string | null)[] = [];
    const m = await mount(<Harness results={results} />);
    const trigger = must(m.container, "button");
    await act(async () => trigger.focus());
    await click(trigger);
    const dialog = must(document, '[role="dialog"][aria-modal="true"]');
    const first = must(dialog, 'button[aria-label="Close dialog"]');
    const last = must(dialog, 'button[type="submit"]');
    assert.equal(document.activeElement, must(dialog, "[data-cancel]"));
    await act(async () => last.focus());
    await key(last, "Tab");
    assert.equal(document.activeElement, first);
    await key(first, "Tab", { shiftKey: true });
    assert.equal(document.activeElement, last);
    await act(async () => void dialog.parentElement!.dispatchEvent(new win.MouseEvent("mousedown", { bubbles: true })));
    assert.deepEqual(results, [false]);
    assert.equal(document.activeElement, trigger);
    await m.unmount();
  });

  await check("prompt accepts an empty value to remove an avatar, and Escape returns null", async () => {
    const results: (boolean | string | null)[] = [];
    const m = await mount(<Harness results={results} />);
    const trigger = must(m.container, "button:nth-child(2)");
    await click(trigger);
    const dialog = must(document, '[role="dialog"]');
    const input = must<HTMLInputElement>(dialog, "input");
    assert.equal(document.activeElement, input);
    assert.equal(input.value, "https://example.com/avatar.png");
    await setValue(input, "");
    await click(must(dialog, 'button[type="submit"]'));
    assert.deepEqual(results, [""]);
    await click(trigger);
    await key(must(document, '[role="dialog"] input'), "Escape");
    assert.deepEqual(results, ["", null]);
    await m.unmount();
  });

  await check("messages dismiss with OK and unmount cancels a pending confirmation", async () => {
    const results: (boolean | string | null)[] = [];
    const m = await mount(<Harness results={results} />);
    await click(must(m.container, "button:nth-child(3)"));
    const dialog = must(document, '[role="dialog"]');
    assert.match(dialog.textContent ?? "", /Could not save/);
    await click(must(dialog, 'button[type="submit"]'));
    assert.deepEqual(results, [true]);
    await click(must(m.container, "button"));
    await m.unmount();
    assert.deepEqual(results, [true, false]);
    assert.equal(document.querySelector('[role="dialog"]'), null);
  });
  finish("app dialogs (UI)");
}
main().catch((error) => { console.error(error); process.exit(1); });
