import "./dom-setup";
import React from "react";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { CollaborativeInput } from "../src/components/workspace/CollaborativeInput";
import { act, mount, must, setValue, win } from "./ui";

async function main() {
  const a = new Y.Doc(), b = new Y.Doc();
  const ta = a.getText("text"), tb = b.getText("text");
  ta.insert(0, "Hello world"); Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const ma = await mount(<CollaborativeInput multiline text={ta} />);
  const mb = await mount(<CollaborativeInput multiline text={tb} />);
  const ia = must<HTMLTextAreaElement>(ma.container, "textarea"), ib = must<HTMLTextAreaElement>(mb.container, "textarea");
  // Native typing has changed the DOM, but its input event has not fired yet.
  ia.value = "Hello local world";
  ia.setSelectionRange(11, 11);
  await setValue(ib, "remote Hello world");
  await act(async () => { Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); });
  assert.equal(ia.value, "Hello local world", "do not overwrite the native input buffer");
  await act(async () => { ia.dispatchEvent(new win.Event("input", { bubbles: true })); });
  assert.equal(ta.toString(), "remote Hello local world");
  assert.equal(ia.value, ta.toString());
  assert.equal(ia.selectionStart, 18, "caret follows the remote prefix");
  await act(async () => { Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); });
  assert.equal(ib.value, ia.value);

  // Composition stays intact across updates, then merges at compositionend.
  await act(async () => { ia.dispatchEvent(new win.CompositionEvent("compositionstart", { bubbles: true })); });
  ia.value += " नमस्ते";
  await setValue(ib, ib.value + " peer");
  await act(async () => { Y.applyUpdate(a, Y.encodeStateAsUpdate(b)); });
  assert.match(ia.value, /नमस्ते$/);
  await act(async () => { ia.dispatchEvent(new win.CompositionEvent("compositionend", { bubbles: true })); });
  assert.match(ia.value, /नमस्ते/); assert.match(ia.value, /peer/);
  await ma.unmount(); await mb.unmount(); a.destroy(); b.destroy();

  // Inserts at either edge of a selection must not become part of the selected
  // text and get overwritten by the next keystroke. Keep backward selections.
  const selected = new Y.Doc(), peer = new Y.Doc();
  const text = selected.getText("text");
  text.insert(0, "left body right"); Y.applyUpdate(peer, Y.encodeStateAsUpdate(selected));
  const mounted = await mount(<CollaborativeInput text={text} />);
  const input = must<HTMLInputElement>(mounted.container, "input");
  input.setSelectionRange(5, 9, "backward");
  peer.getText("text").insert(9, " suffix");
  peer.getText("text").insert(5, "prefix ");
  await act(async () => { Y.applyUpdate(selected, Y.encodeStateAsUpdate(peer)); });
  assert.equal(input.value.slice(input.selectionStart!, input.selectionEnd!), "body");
  assert.equal(input.selectionDirection, "backward");
  const pos = input.selectionStart!;
  input.value = input.value.slice(0, pos) + "mine" + input.value.slice(input.selectionEnd!);
  input.setSelectionRange(pos + 4, pos + 4);
  await act(async () => { input.dispatchEvent(new win.Event("input", { bubbles: true })); });
  assert.equal(text.toString(), "left prefix mine suffix right");
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(selected));
  assert.equal(peer.getText("text").toString(), text.toString());
  await mounted.unmount(); selected.destroy(); peer.destroy();
  console.log("Collaborative inputs preserve native keystrokes, selection and IME composition: ALL PASSED");
  process.exit(0);
}
main().catch((error) => { console.error(error); process.exit(1); });
