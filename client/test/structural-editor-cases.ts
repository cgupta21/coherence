import { expect, type BrowserContext, type Page } from "@playwright/test";

type Participant = { page: Page; context: BrowserContext };
export type ArrivalOrder = "actor-first" | "peer-first";
type Range = [line: number, from: number, to?: number];
type Leaf = { type?: string; text?: string; marks?: { type: string }[]; content?: Leaf[] };
const tail = "Sentinel";
const seats = ["①", "②", "③"];
const clip = "https://fixture.test/example";

export type StructuralContext = {
  users: Participant[];
  select(user: Participant, ...range: Range): Promise<void>;
  selection(user: Participant): Promise<string>;
  read(user: Participant): Promise<string>;
  ready(): Promise<void>;
  uploadImage(): Promise<{ src: string; name: string; size: number }>;
  offline(user: Participant, enabled: boolean): Promise<void>;
  concurrent(actions: [() => Promise<void>, (() => Promise<void>) | null], offlinePeer?: Participant): Promise<void>;
};
type Verdict = { expected: string; actual: string; status: "pass" | "fail" | "unsupported" };
export type StructuralCase = {
  name: string;
  base: string[];
  edit(context: StructuralContext): Promise<void>;
  grade(context: StructuralContext, text: string): Promise<Verdict> | Verdict;
};
const verdict = (expected: string, actual: string): Verdict =>
  ({ expected, actual, status: expected === actual ? "pass" : "fail" });

const expectedText = (body: string[]) => (c: StructuralContext, text: string) => {
  // The extra three seats insert at the same caret. Their relative order is
  // arbitrary, but every insertion must survive once in the separate paragraph.
  const rows = text.split("\n");
  const last = rows.pop() ?? "";
  const count = c.users.length - 2;
  if (last.startsWith(tail)) rows.push(tail + [...last.slice(tail.length)].sort().join(""));
  else rows.push(last);
  return verdict([...body, tail + seats.slice(0, count).join("")].join("\n"), rows.join("\n"));
};
const expectedListText = (body: string[]) => (c: StructuralContext, text: string) =>
  expectedText(body)(c, text.split("\n").filter(Boolean).join("\n"));
const baseline = (...lines: string[]) => [...lines, tail];
const type = (user: Participant, text: string) => user.page.keyboard.insertText(text);
const key = (user: Participant, name: string) => user.page.keyboard.press(name);

function deleteDuringPeerEdit(offline = false): StructuralCase {
  return {
    name: offline ? "delete-block-while-peer-edits-offline" : "delete-block-while-peer-edits-it",
    base: baseline("Head", "Remove this block"),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 1, 0), c.select(b, 1, 6)]);
      await key(a, "Shift+ArrowDown");
      expect(await c.selection(a)).toBe("Remove this block");
      if (!offline) {
        await c.concurrent([() => key(a, "Delete"), () => type(b, "!")]);
        return;
      }
      await c.offline(b, true);
      try {
        await type(b, "!");
        await expect.poll(() => c.read(b)).toContain("Remove! this block");
        expect(await c.read(a)).toContain("Remove this block");
        await c.concurrent([() => key(a, "Delete"), null], b);
      } finally { await c.offline(b, false); }
    },
    grade: expectedText(["Head"]),
  };
}

const TEXT = "Leftmoving text";
const RIGHT = "moving text";
const EDITED = "mo!ving text";

function structure(name: string, mode: "split" | "backspace" | "delete", offline = false): StructuralCase {
  const base = mode === "split" ? baseline(TEXT) : baseline("Left", RIGHT);
  return {
    name, base,
    async edit(c) {
      const [a, b] = c.users;
      const structural: Range = mode === "backspace" ? [1, 0] : [0, 4];
      const typing: Range = mode === "split" ? [0, 6] : [1, 2];
      const command = mode === "split" ? "Enter" : mode === "backspace" ? "Backspace" : "Delete";
      await Promise.all([c.select(a, ...structural), c.select(b, ...typing)]);
      if (!offline) {
        await c.concurrent([() => key(a, command), () => type(b, "!")]);
        return;
      }
      await c.offline(b, true);
      try {
        await type(b, "!");
        if ((await c.read(a)).includes("!")) throw new Error("Offline draft reached the online editor before reconnection");
        if (!(await c.read(b)).includes("!")) throw new Error("Offline input did not reach the local model");
        await c.concurrent([() => key(a, command), null], b);
      } finally { await c.offline(b, false); }
    },
    grade: expectedText(mode === "split" ? ["Left", EDITED] : ["Left" + EDITED]),
  };
}

async function marks(user: Participant, mark: string) {
  return user.page.locator(".tiptap").evaluate((el, mark) => {
    const editor = (el as HTMLElement & { editor: { getJSON(): Leaf } }).editor;
    return editor.getJSON().content?.[0]?.content?.filter(
      leaf => leaf.marks?.some(entry => entry.type === mark),
    ).map(leaf => leaf.text).join("") ?? "";
  }, mark);
}

export const richStructuralCases: StructuralCase[] = [
  structure("enter-with-insert-in-moving-text", "split"),
  structure("backspace-join-with-insert", "backspace"),
  structure("delete-join-with-insert", "delete"),
  {
    name: "overlapping-bold-and-italic", base: baseline("abcdefghij"),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 1, 6), c.select(b, 0, 4, 9)]);
      await c.concurrent([() => key(a, "Control+b"), () => key(b, "Control+i")]);
    },
    async grade(c, text) {
      const chars = expectedText(["abcdefghij"])(c, text);
      if (chars.status !== "pass") return chars;
      return verdict("bold=bcdef; italic=efghi",
        "bold=" + await marks(c.users[0], "bold") + "; italic=" + await marks(c.users[0], "italic"));
    },
  },
  {
    name: "concurrent-bold-right-boundary", base: baseline("boldtail"),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 0, 4), c.select(b, 0, 4)]);
      await c.concurrent([() => key(a, "Control+b"), () => type(b, "!")]);
    },
    async grade(c, text) {
      const chars = expectedText(["bold!tail"])(c, text);
      if (chars.status !== "pass") return chars;
      return verdict("bold!", await marks(c.users[0], "bold"));
    },
  },
  {
    name: "known-bold-left-and-right-boundaries", base: baseline("LboldR"),
    async edit(c) {
      const [a, b] = c.users;
      await c.select(a, 0, 1, 5);
      await key(a, "Control+b");
      await c.ready();
      await Promise.all([c.select(a, 0, 1), c.select(b, 0, 5)]);
      await c.concurrent([() => type(a, "X"), () => type(b, "Y")]);
    },
    async grade(c, text) {
      const chars = expectedText(["LXboldYR"])(c, text);
      if (chars.status !== "pass") return chars;
      return verdict("boldY", await marks(c.users[0], "bold"));
    },
  },
  {
    name: "hyperlink-paste-overlapping-bold", base: baseline("abcd"),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 1, 3), c.select(b, 0, 2)]);
      await b.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(b.page.url()).origin });
      await b.page.evaluate(async href => navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob(['<a href="' + href + '">LINK</a>'], { type: "text/html" }),
        "text/plain": new Blob(["LINK"], { type: "text/plain" }),
      })]), clip);
      await c.concurrent([() => key(a, "Control+b"), () => key(b, "Control+v")]);
    },
    async grade(c, text) {
      const chars = expectedText(["abLINKcd"])(c, text);
      if (chars.status !== "pass") return chars;
      const links = await c.users[0].page.locator(".tiptap a").count();
      return { status: links ? "pass" : "unsupported", expected: "A pasted hyperlink plus adjacent bold",
        actual: links ? "Link rendered" : "Pasted label retained as plain text. No hyperlink mark is registered." };
    },
  },
  {
    name: "overlapping-delete-and-replace", base: baseline("abcdefghij"),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 2, 7), c.select(b, 0, 5, 8)]);
      await c.concurrent([() => key(a, "Delete"), () => type(b, "Q")]);
    },
    grade: expectedText(["abQij"]),
  },
  deleteDuringPeerEdit(),
  structure("offline-insert-across-split", "split", true),
  structure("offline-insert-across-merge", "backspace", true),
  {
    name: "local-undo-after-split-and-peer-edit", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await c.select(a, 0, 4);
      await c.concurrent([() => key(a, "Enter"), null]);
      await c.ready();
      await c.select(b, 1, 2);
      await type(b, "!");
      await c.ready();
      await expect.poll(async () => (await c.read(a)).split("\n").slice(0, 2)).toEqual(["Left", EDITED]);
      // A still owns the most recent local undo group. The payload from B
      // arrived after the split, so undo should only remove A's block break.
      await a.page.getByTitle("Undo (Ctrl+Z)", { exact: true }).click();
    },
    grade: expectedText(["Left" + EDITED]),
  },
];

const stableSelection: StructuralCase = {
  name: "selection-follows-content-after-split", base: baseline(TEXT),
  async edit(c) {
    const [a, b] = c.users;
    await Promise.all([c.select(a, 0, 4), c.select(b, 0, 4, 10)]);
    if (await a.page.locator(".cm-content").count()) {
      await expect(a.page.locator(".cm-ySelection").first()).toBeVisible({ timeout: 8000 });
    }
    await c.concurrent([() => key(a, "Enter"), null]);
  },
  async grade(c, text) {
    const chars = expectedText(["Left", RIGHT])(c, text);
    if (chars.status !== "pass") return chars;
    return verdict("moving", await c.selection(c.users[1]));
  },
};
richStructuralCases.push(stableSelection);

const stableCaret: StructuralCase = {
  name: "caret-follows-content-after-split", base: baseline(TEXT),
  async edit(c) {
    const [a, b] = c.users;
    await Promise.all([c.select(a, 0, 4), c.select(b, 0, 6)]);
    await c.concurrent([() => key(a, "Enter"), null]);
    await c.ready();
    await type(b, "!");
  },
  grade: expectedText(["Left", EDITED]),
};
richStructuralCases.push(stableCaret);

export const experimentalStructuralCases: StructuralCase[] = [
  {
    name: "clipboard-copy-and-paste-round-trip", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await a.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(a.page.url()).origin });
      await c.select(a, 0, 0, 4);
      await key(a, "Control+b");
      await c.ready();
      await key(a, "Control+c");
      await Promise.all([c.select(a, 0, 10), c.select(b, 0, 11)]);
      await c.concurrent([() => key(a, "Control+v"), () => type(b, "!")]);
    },
    async grade(c, text) {
      const copy = expectedText(["LeftmovingLeft !text"])(c, text);
      if (copy.status !== "pass") return copy;
      return verdict("LeftLeft", await marks(c.users[0], "bold"));
    },
  },
  {
    name: "multiline-clipboard-with-peer-edit", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 4), c.select(b, 0, 11)]);
      await a.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(a.page.url()).origin });
      await a.page.evaluate(() => navigator.clipboard.writeText("one\ntwo"));
      await c.concurrent([() => key(a, "Control+v"), () => type(b, "!")]);
    },
    grade: expectedText(["Leftone", "twomoving !text"]),
  },
  {
    name: "clipboard-rejects-unsupported-content", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await c.select(a, 0, 4);
      await a.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(a.page.url()).origin });
      await a.page.evaluate(async () => navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob(["<table><tbody><tr><td>outside fixture schema</td></tr></tbody></table>"], { type: "text/html" }),
      })]));
      await key(a, "Control+v");
      await expect(a.page.getByRole("alert")).toContainText("Edit rejected");
      expect(await c.read(a)).toBe(TEXT + "\n" + tail);
      await c.select(b, 0, 4);
      await c.concurrent([async () => {
        await c.select(a, 0, 1);
        await type(a, "!");
      }, () => type(b, "?")]);
    },
    grade: expectedText(["L!eft?moving text"]),
  },
  {
    name: "typed-soft-break-and-paragraph", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 4), c.select(b, 0, 10)]);
      await c.concurrent([() => key(a, "Shift+Enter"), () => key(b, "Enter")]);
    },
    async grade(c, text) {
      const chars = expectedText(["Left", "moving", " text"])(c, text);
      if (chars.status !== "pass") return chars;
      const observed = await c.users[0].page.locator(".tiptap").evaluate(el => {
        const editor = (el as HTMLElement & { editor: { getJSON(): Leaf } }).editor;
        return editor.getJSON().content?.map(p => p.content?.map(n => n.type).join(",")).join("|");
      });
      return verdict("text,hardBreak,text|text|text", observed ?? "");
    },
  },
  {
    name: "remote-backward-selection-follows-split", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 4), c.select(b, 0, 10, 4)]);
      await expect(a.page.locator('[data-peer="Matrix User 1"]')).toBeAttached();
      await c.concurrent([() => key(a, "Enter"), null]);
    },
    async grade(c, text) {
      const result = expectedText(["Left", RIGHT])(c, text);
      if (result.status !== "pass") return result;
      const [a, b] = c.users;
      const cursor = a.page.locator('[data-peer="Matrix User 1"]');
      const inner = await b.page.locator(".tiptap").evaluate(el => {
        const { anchor, head } = (el as HTMLElement & { editor: { state: { selection: { anchor: number; head: number } } } }).editor.state.selection;
        return { anchor, head };
      });
      await expect(cursor).toHaveAttribute("data-anchor", String(inner.anchor));
      await expect(cursor).toHaveAttribute("data-head", String(inner.head));
      return verdict("backward moving", (inner.anchor > inner.head ? "backward " : "forward ") + await c.selection(b));
    },
  },
  {
    name: "redo-preserves-peer-text", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await c.select(a, 0, 4);
      await c.concurrent([() => key(a, "Enter"), null]);
      await c.ready();
      await c.select(b, 1, 2);
      await type(b, "!");
      await c.ready();
      await expect.poll(async () => (await c.read(a)).split("\n").slice(0, 2)).toEqual(["Left", EDITED]);
      await a.page.getByTitle("Undo (Ctrl+Z)", { exact: true }).click();
      await c.ready();
      const score = expectedText(["Left" + EDITED]);
      await expect.poll(async () => score(c, await c.read(a)).actual).toEqual(score(c, "").expected);
      await a.page.getByTitle("Redo (Ctrl+Y)", { exact: true }).click();
    },
    grade: expectedText(["Left", EDITED]),
  },
  {
    name: "ime-replacement-during-remote-edit", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await c.select(a, 0, 4);
      await c.select(b, 0, 11);
      const cdp = await a.context.newCDPSession(a.page);
      try {
        await cdp.send("Input.imeSetComposition", { text: "か", selectionStart: 1, selectionEnd: 1 });
        await type(b, "!");
        await b.page.getByTitle("Synced", { exact: true }).waitFor();
        await Promise.all(c.users.slice(2).map(async (user, i) => {
          await c.select(user, 1, tail.length);
          await type(user, seats[i]);
        }));
        await cdp.send("Input.imeSetComposition", { text: "漢", selectionStart: 1, selectionEnd: 1 });
        await cdp.send("Input.insertText", { text: "漢" });
      } finally { await cdp.detach(); }
    },
    grade: expectedText(["Left漢moving !text"]),
  },
];

export const codeStructuralCases: StructuralCase[] = [
  structure("enter-with-insert-in-moving-text", "split"),
  {
    name: "two-newlines-at-the-same-position", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await Promise.all([c.select(a, 0, 4), c.select(b, 0, 4)]);
      await c.concurrent([() => key(a, "Enter"), () => key(b, "Enter")]);
    },
    grade: expectedText(["Left", "", RIGHT]),
  },
  structure("backspace-join-with-insert", "backspace"),
  structure("delete-join-with-insert", "delete"),
  stableSelection,
  stableCaret,
];

export const sc04bStructuralCases: StructuralCase[] = [
  deleteDuringPeerEdit(),
  deleteDuringPeerEdit(true),
  structure("enter-with-insert-in-moving-text", "split"),
  structure("backspace-join-with-insert", "backspace"),
  structure("offline-insert-across-split", "split", true),
  structure("offline-insert-across-merge", "backspace", true),
  {
    name: "headings-align-and-six-marks",
    base: ["Heading"],
    async edit(c) {
      const [a, b] = c.users;
      // Convert standalone Heading to H2 center (TipTap TrailingNode auto-creates standalone trailing paragraph at child(1)).
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.chain().setTextSelection(2).setHeading({ level: 2 }).setTextAlign("center").run();
      });
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
      });
      await type(a, "Styled code here");
      await key(a, "Enter");
      await type(a, tail);
      await c.ready();

      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        const p2Pos = editor.state.doc.child(0).nodeSize;
        editor.chain()
          .setTextSelection(p2Pos + 2)
          .setTextAlign("right")
          .setTextSelection({ from: p2Pos + 1, to: p2Pos + 7 })
          .setBold()
          .setItalic()
          .setStrike()
          .run();
      });
      await c.concurrent([
        async () => {
          await a.page.locator(".tiptap").evaluate(el => {
            const editor = (el as any).editor;
            const p2Pos = editor.state.doc.child(0).nodeSize;
            editor.chain()
              .setTextSelection({ from: p2Pos + 1, to: p2Pos + 7 })
              .setUnderline()
              .setFontSize(24)
              .run();
          });
        },
        async () => {
          await b.page.locator(".tiptap").evaluate(el => {
            const editor = (el as any).editor;
            const p2Pos = editor.state.doc.child(0).nodeSize;
            editor.chain().setTextSelection({ from: p2Pos + 8, to: p2Pos + 12 }).setCode().run();
          });
        },
      ]);
    },
    async grade(c, text) {
      const chars = expectedText(["Heading", "Styled code here"])(c, text);
      if (chars.status !== "pass") return chars;
      const summary = await c.users[0].page.locator(".tiptap").evaluate(el => {
        const json = (el as any).editor.getJSON();
        const h = json.content[0];
        const p = json.content[1];
        const m0 = (p.content[0].marks ?? []).map((m: any) => m.type === "fontSize" ? `fontSize:${m.attrs.size}` : m.type).sort().join(",");
        const m1 = (p.content[2].marks ?? []).map((m: any) => m.type).join(",");
        return `${h.type}:${h.attrs.level}:${h.attrs.textAlign}|${p.attrs.textAlign}|${m0}|${m1}`;
      });
      return verdict("heading:2:center|right|bold,fontSize:24,italic,strike,underline|code", summary);
    },
  },
  {
    name: "task-list-concurrent-toggle-and-offline-edit",
    base: ["Task One"],
    async edit(c) {
      const [a, b] = c.users;
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.chain().setTextSelection(2).toggleTaskList().run();
      });
      // TrailingNode already created standalone trailing paragraph at child(1); type Sentinel there.
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
      });
      await type(a, tail);
      await c.ready();

      await c.offline(b, true);
      try {
        await b.page.locator(".tiptap").focus();
        await b.page.locator(".tiptap").evaluate(el => {
          const editor = (el as any).editor;
          editor.commands.setTextSelection(11); // end of "Task One"
        });
        await type(b, "!");
        await expect.poll(() => c.read(b)).toContain("Task One!");
        if ((await c.read(a)).includes("!")) throw new Error("Offline task edit leaked before reconnect");
        await c.concurrent([
          async () => {
            await a.page.locator('.tiptap ul[data-type="taskList"] li input[type="checkbox"]').first().click();
          },
          null,
        ], b);
      } finally { await c.offline(b, false); }
    },
    async grade(c, text) {
      const chars = expectedListText(["Task One!"])(c, text);
      if (chars.status !== "pass") return chars;
      const checked = await c.users[0].page.locator(".tiptap").evaluate(el =>
        Boolean((el as any).editor.getJSON().content[0].content[0].attrs.checked)
      );
      return verdict("checked=true", `checked=${checked}`);
    },
  },
  {
    name: "nested-list-indent-outdent-and-peer-edit",
    base: ["First"],
    async edit(c) {
      const [a, b] = c.users;
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.chain().setTextSelection(2).toggleBulletList().run();
      });
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize - 3);
      });
      await key(a, "Enter");
      await type(a, "Second");
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
      });
      await type(a, tail);
      await c.ready();

      await a.page.locator(".tiptap").focus();
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        const item1Size = editor.state.doc.child(0).child(0).nodeSize;
        editor.commands.setTextSelection(1 + item1Size + 3);
      });
      await b.page.locator(".tiptap").focus();
      await b.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        const item1Size = editor.state.doc.child(0).child(0).nodeSize;
        editor.commands.setTextSelection(1 + item1Size + 8); // end of "Second"
      });

      await c.concurrent([() => key(a, "Tab"), () => type(b, "!")]);
      await c.ready();
      const nestedCount = await a.page.locator(".tiptap ul ul li").count();
      expect(nestedCount).toBe(1);

      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        const ul = editor.state.doc.child(0);
        const item1 = ul.child(0);
        editor.commands.setTextSelection(1 + item1.firstChild!.nodeSize + 5);
        editor.commands.liftListItem("listItem");
      });
      await c.ready();
      expect(await a.page.locator(".tiptap ul ul li").count()).toBe(0);
    },
    grade: expectedListText(["First", "Second!"]),
  },
  {
    name: "subtree-move-preserves-identities",
    base: ["Alpha"],
    async edit(c) {
      const [a, b] = c.users;
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.chain().setTextSelection(2).toggleBulletList().run();
      });
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize - 3);
      });
      await key(a, "Enter");
      await type(a, "Beta");
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize - 3);
      });
      await key(a, "Enter");
      await type(a, "Gamma");
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
      });
      await type(a, tail);
      await c.ready();

      const beforeIds = await a.page.evaluate(() => {
        const body = (window as any).sc04bApi.getCanonical();
        const list = body.blocks[body.root[0].id];
        const gammaSlot = list.children[2];
        const gammaFlow = body.blocks[gammaSlot.id].children[0].id;
        return { listId: body.root[0].id, alphaSlot: list.children[0], gammaSlot, gammaFlow };
      });

      await b.page.locator(".tiptap").focus();
      await b.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        const list = editor.state.doc.child(0);
        const gammaPos = 1 + list.child(0).nodeSize + list.child(1).nodeSize;
        editor.commands.setTextSelection(gammaPos + 7);
      });

      await c.concurrent([
        async () => {
          await a.page.evaluate(({ listId, alphaSlot, gammaSlot }) => {
            (window as any).sc04bApi.moveSlot({
              slot: gammaSlot,
              from: listId,
              to: listId,
              left: null,
              right: alphaSlot,
            });
          }, beforeIds);
        },
        () => type(b, "!"),
      ]);
      await c.ready();

      const afterFlow = await a.page.evaluate(({ listId }) => {
        const body = (window as any).sc04bApi.getCanonical();
        const movedFirst = body.blocks[listId].children[0];
        return { itemId: movedFirst.id, flowId: body.blocks[movedFirst.id].children[0].id };
      }, beforeIds);
      expect(afterFlow.itemId).toBe(beforeIds.gammaSlot.id);
      expect(afterFlow.flowId).toBe(beforeIds.gammaFlow);
    },
    grade: expectedListText(["Gamma!", "Alpha", "Beta"]),
  },
  {
    name: "redo-preserves-peer-text", base: baseline(TEXT),
    async edit(c) {
      const [a, b] = c.users;
      await c.select(a, 0, 4);
      await c.concurrent([() => key(a, "Enter"), null]);
      await c.ready();
      await c.select(b, 1, 2);
      await type(b, "!");
      await c.ready();
      await expect.poll(async () => (await c.read(a)).split("\n").slice(0, 2)).toEqual(["Left", EDITED]);
      await a.page.getByTitle("Undo (Ctrl+Z)", { exact: true }).click();
      await c.ready();
      const score = expectedText(["Left" + EDITED]);
      await expect.poll(async () => score(c, await c.read(a)).actual).toEqual(score(c, "").expected);
      await a.page.getByTitle("Redo (Ctrl+Y)", { exact: true }).click();
    },
    grade: expectedText(["Left", EDITED]),
  },
  {
    name: "rejected-cross-flow-join-preserves-content",
    base: ["Heading"],
    async edit(c) {
      const [a, b] = c.users;
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.chain().setTextSelection(2).setHeading({ level: 1 }).run();
      });
      await a.page.locator(".tiptap").evaluate(el => {
        const editor = (el as any).editor;
        editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
      });
      await type(a, "Paragraph");
      await key(a, "Enter");
      await type(a, tail);
      await c.ready();
      // Place caret at start of Paragraph (child 1) and press Backspace -> must be rejected cleanly!
      await c.select(a, 1, 0);
      await key(a, "Backspace");
      await expect(a.page.getByRole("alert")).toContainText("Edit rejected");
      expect(await c.read(a)).toContain("Heading\nParagraph");
      await c.select(a, 1, 9);
      await c.select(b, 0, 7);
      await c.concurrent([() => type(a, "!"), () => type(b, "?")]);
    },
    grade: expectedText(["Heading?", "Paragraph!"]),
  },
];

export const sc04bVerificationCases = [
  stableSelection,
  stableCaret,
  experimentalStructuralCases.find(entry => entry.name === "remote-backward-selection-follows-split")!,
];

export const sc04cMediaCase: StructuralCase = {
  name: "media-move-resize-delete-and-offline-peer",
  base: baseline("Keep"),
  async edit(c) {
    const [a, b] = c.users;
    const asset = await c.uploadImage();
    await a.page.locator(".tiptap").evaluate((el, attrs) => {
      const editor = (el as any).editor;
      const { schema, view, state } = editor;
      view.dispatch(state.tr.insert(0, schema.nodes.horizontalRule.create())
        .insert(0, schema.nodes.image.create(attrs)));
    }, asset);
    await c.ready();
    const imageId = await a.page.evaluate(() => (window as any).sc04bApi.getCanonical().root[0].id);
    await c.concurrent([
      () => a.page.getByRole("button", { name: "Move image" }).press("ArrowDown"),
      async () => {
        const width = b.page.getByRole("spinbutton", { name: "Image width (pixels)" });
        await width.fill("480");
        await width.press("Enter");
      },
    ]);
    await c.ready();
    const afterMove = expectedListText(["Keep"])(c, await c.read(a));
    expect(afterMove.actual).toBe(afterMove.expected);
    for (const { page } of c.users) {
      const image = await page.evaluate(id => {
        const body = (window as any).sc04bApi.getCanonical();
        return { index: body.root.findIndex((slot: any) => slot.id === id), attrs: body.blocks[id]?.attrs };
      }, imageId);
      expect(image.index).toBe(1);
      expect(image.attrs).toMatchObject({ src: asset.src, width: 480 });
      await expect(page.locator(".tiptap img.coh-media-img")).toHaveCount(1);
    }
    await c.offline(b, true);
    try {
      await c.select(b, 2, 4);
      await type(b, "!");
      await c.concurrent([
        async () => {
          await a.page.getByRole("button", { name: "Move image" }).click();
          await a.page.locator(".tiptap").press("Backspace");
        },
        null,
      ], b);
    } finally { await c.offline(b, false); }
    await c.ready();
    for (const { page } of c.users) await expect(page.locator(".tiptap img.coh-media-img")).toHaveCount(0);
    const assetResponse = await a.page.evaluate(async src => (await fetch(src)).status, asset.src);
    expect(assetResponse).toBe(200);
  },
  grade(c, text) {
    // This case has two deliberate concurrent rounds, each with one
    // independent sentinel edit per extra participant.
    const rows = text.split("\n").filter(Boolean);
    const actualTail = rows.pop() ?? "";
    const markers = seats.slice(0, c.users.length - 2).flatMap(seat => [seat, seat]).join("");
    return verdict("Keep!\n" + tail + markers, [...rows,
      actualTail.startsWith(tail) ? tail + [...actualTail.slice(tail.length)].sort().join("") : actualTail,
    ].join("\n"));
  },
};

export const sc04dSelectionCase: StructuralCase = {
  name: "cross-flow-selection-format-and-offline-peer",
  base: ["Heading"],
  async edit(c) {
    const [actor, peer] = c.users;
    await actor.page.locator(".tiptap").evaluate(element => {
      const editor = (element as any).editor;
      editor.chain().setTextSelection(2).setHeading({ level: 2 }).run();
      editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize + 1);
    });
    await type(actor, "Peer");
    await key(actor, "Enter");
    await type(actor, tail);
    await c.ready();
    await actor.page.locator(".tiptap").focus();
    await actor.page.locator(".tiptap").evaluate(element => {
      const editor = (element as any).editor;
      const pos = editor.state.doc.child(0).nodeSize + 4;
      const { constructor } = editor.state.selection;
      editor.view.dispatch(editor.state.tr.setSelection(constructor.create(editor.state.doc, pos, 3)));
    });
    const copied = await actor.page.locator(".tiptap").evaluate(element => {
      const clipboardData = new DataTransfer();
      element.dispatchEvent(new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }));
      return clipboardData.getData("text/plain");
    });
    expect(copied).toMatch(/^ading\s+Pee$/);
    await expect(peer.page.locator('[data-peer="Matrix User 0"]')).toHaveAttribute("data-head", "3");
    await c.offline(peer, true);
    try {
      await c.select(peer, 1, 1);
      await type(peer, "!");
      await expect.poll(() => c.read(peer)).toContain("P!eer");
      await c.concurrent([() => key(actor, "Control+b"), null], peer);
    } finally { await c.offline(peer, false); }
    await c.ready();
    const selection = await actor.page.locator(".tiptap").evaluate(element => {
      const { anchor, head } = (element as any).editor.state.selection;
      return { anchor, head };
    });
    expect(selection.anchor).toBeGreaterThan(selection.head);
    expect(selection.head).toBe(3);
    for (const { page } of c.users) {
      await expect(page.locator(".tiptap h2 strong")).toHaveText("ading");
      await expect(page.locator(".tiptap p strong")).toHaveText("P!ee");
    }
    await actor.page.getByTitle("Undo (Ctrl+Z)", { exact: true }).click();
    await c.ready();
    await expect(actor.page.locator(".tiptap strong")).toHaveCount(0);
    await actor.page.getByTitle("Redo (Ctrl+Y)", { exact: true }).click();
    await c.ready();
    await expect(actor.page.locator(".tiptap p strong")).toHaveText("P!ee");
  },
  grade: expectedText(["Heading", "P!eer"]),
};

export const sc04dDragCase: StructuralCase = {
  name: "sc04d-native-media-drag-and-inline-paste",
  base: baseline("Keep"),
  async edit(c) {
    const [actor, peer] = c.users;
    const asset = await c.uploadImage();
    await actor.page.locator(".tiptap").evaluate((element, attrs) => {
      const editor = (element as any).editor;
      const { schema, state, view } = editor;
      view.dispatch(state.tr.insert(0, schema.nodes.horizontalRule.create())
        .insert(0, schema.nodes.horizontalRule.create()).insert(0, schema.nodes.image.create(attrs)));
    }, asset);
    await c.ready();
    const imageId = await actor.page.evaluate(() => (window as any).sc04bApi.getCanonical().root[0].id);
    await c.select(peer, 3, 4);
    await c.concurrent([
      () => actor.page.getByRole("button", { name: "Move image" }).dragTo(actor.page.locator(".tiptap hr").last()),
      () => type(peer, "!"),
    ]);
    await c.ready();
    for (const { page } of c.users) {
      await expect(page.locator(".tiptap img.coh-media-img")).toHaveCount(1);
      expect(await page.evaluate(id => {
        const body = (window as any).sc04bApi.getCanonical();
        return body.root.findIndex((slot: any) => slot.id === id);
      }, imageId)).toBeGreaterThan(0);
    }
    await c.select(actor, 3, 5);
    await actor.page.locator(".tiptap").evaluate(element => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", " Paste");
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await c.ready();
    await expect.poll(() => c.read(actor)).toContain("Keep! Paste");
    await actor.page.getByTitle("Undo (Ctrl+Z)", { exact: true }).click();
    await c.ready();
    await expect.poll(() => c.read(actor)).toContain("Keep!");
  },
  grade: expectedListText(["Keep!"]),
};
