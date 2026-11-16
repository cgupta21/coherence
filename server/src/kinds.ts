import * as Y from "yjs";
import { FRAGMENT, countWords, fragmentText, replaceFragment } from "./richText";

/**
 * Coherence has three kinds of shared document. All of them are one Y.Doc:
 *  - rich   ("doc" | "note") – Tiptap text in the Y.XmlFragment "default"
 *  - code   ("code")         – Y.Map "files": path -> Y.Text, Y.Map "folders": path -> true (empty folders),
 *                              Y.Map "assets": path -> { id, name, mime, size } (images/video/pdf… stored in the media table)
 *  - sheet  ("sheet")        – Y.Array "sheets" of Y.Map { id, name, nrows, ncols, cells: Y.Map<raw text by "A1">,
 *                              fmt: Y.Map<JSON style by "A1">, cols: Y.Map<width by column index> }
 *  - slides ("slides")       – Y.Array "slides" of Y.Map { id, bg, elements: Y.Array<Y.Map> }
 *      element Y.Map: id, type ("text"|"rect"|"ellipse"|"image"|"video"|"audio"), x, y, w, h (960×540 space),
 *      text (Y.Text), fontFamily, fontSize, color, bold, italic, underline, align, valign,
 *      fill, stroke, strokeWidth, radius, src (image data URL)
 * The browser mirrors this schema in client/src/lib/slides/model.ts and lib/code/files.ts.
 */
export const CATEGORIES = ["doc", "note", "code", "slides", "sheet"] as const;
export type Category = (typeof CATEGORIES)[number];
export const isCategory = (c: unknown): c is Category => CATEGORIES.includes(c as Category);
export const isRich = (c: string) => c !== "code" && c !== "slides" && c !== "sheet";

const MAX_INDEX_CHARS = 200_000;

const asText = (v: unknown): string => (v instanceof Y.Text ? v.toString() : "");

/** Text fields from current clients, with compatibility for legacy string snapshots. */
export function readTextField(map: Y.Map<unknown>, key: string): string {
  const v = map.get(key);
  if (v && typeof v === "object" && "sharedText" in v && typeof v.sharedText === "string") {
    return map.doc!.getText(v.sharedText).toString();
  }
  return typeof v === "string" ? v : asText(v);
}

/** Plain text used for search + list previews, and a count (words / files / slides). */
export function summarize(doc: Y.Doc, category: string): { text: string; count: number } {
  if (category === "code") {
    const files = doc.getMap("files");
    const assetPaths = [...doc.getMap("assets").keys()];
    const paths = [...files.keys(), ...assetPaths].sort();
    let body = "";
    for (const p of [...files.keys()].sort()) {
      if (body.length > MAX_INDEX_CHARS) break;
      body += `\n${p}\n${asText(files.get(p))}`;
    }
    return { text: `${paths.join("\n")}\n${body}`.slice(0, MAX_INDEX_CHARS), count: paths.length };
  }
  if (category === "sheet") {
    const sheets = doc.getArray("sheets");
    const lines: string[] = [];
    let cells = 0;
    sheets.forEach((s) => {
      if (!(s instanceof Y.Map)) return;
      const data = s.get("cells");
      const parts: string[] = [];
      if (data instanceof Y.Map) {
        const keys = [...data.keys()].sort((a, b) => a.length - b.length || a.localeCompare(b));
        for (const k of keys) {
          const v = readTextField(data, k);
          if (typeof v === "string" && v !== "") {
            cells++;
            if (parts.join(" ").length < MAX_INDEX_CHARS / 4) parts.push(`${k}=${v}`);
          }
        }
      }
      lines.push(`${String(s.get("name") ?? "Sheet")}: ${parts.join(" ")}`);
    });
    return { text: lines.join("\n").slice(0, MAX_INDEX_CHARS), count: cells };
  }
  if (category === "slides") {
    const slides = doc.getArray("slides");
    const lines: string[] = [];
    slides.forEach((s, i) => {
      if (!(s instanceof Y.Map)) return;
      const els = s.get("elements");
      const parts: string[] = [];
      if (els instanceof Y.Array) {
        els.forEach((e) => {
          if (e instanceof Y.Map) {
            const t = asText(e.get("text")).trim();
            if (t) parts.push(t);
          }
        });
      }
      lines.push(`Slide ${i + 1}: ${parts.join(" · ")}`);
    });
    return { text: lines.join("\n").slice(0, MAX_INDEX_CHARS), count: slides.length };
  }
  const text = fragmentText(doc.getXmlFragment(FRAGMENT));
  return { text, count: countWords(text) };
}

// ---------- seeding ----------
function textEl(id: string, o: Record<string, unknown>, text: string) {
  return new Y.Map<unknown>(
    Object.entries({
      id,
      type: "text",
      fontFamily: "Inter",
      fontSize: 28,
      color: "#1E1F1D",
      bold: false,
      italic: false,
      underline: false,
      align: "left",
      valign: "top",
      fill: "",
      stroke: "",
      strokeWidth: 0,
      radius: 0,
      src: "",
      ...o,
      text: new Y.Text(text),
    })
  );
}

export function seed(doc: Y.Doc, category: string) {
  if (category === "code") {
    doc.getMap("files").set(
      "README.md",
      new Y.Text("# My project\n\nShare this workspace with friends and code together.\nUpload a folder, or create files from the explorer on the left.\n")
    );
  } else if (category === "sheet") {
    doc.getArray("sheets").push([
      new Y.Map<unknown>(
        Object.entries({ id: "sh1", name: "Sheet1", nrows: 100, ncols: 26, cells: new Y.Map(), fmt: new Y.Map(), cols: new Y.Map() })
      ),
    ]);
  } else if (category === "slides") {
    const slide = new Y.Map<unknown>(
      Object.entries({
        id: "s1",
        bg: "#FFFFFF",
        elements: Y.Array.from([
          textEl("e1", { x: 80, y: 170, w: 800, h: 110, fontSize: 56, bold: true, align: "center", valign: "middle" }, "Presentation title"),
          textEl("e2", { x: 160, y: 300, w: 640, h: 70, fontSize: 26, color: "#6B685F", align: "center" }, "Click to edit this subtitle"),
        ]),
      })
    );
    doc.getArray("slides").push([slide]);
  }
}

/** Replace the live document's content with the content of a snapshot (as a new CRDT update). */
export function replaceContent(live: Y.Doc, snap: Y.Doc, category: string) {
  if (category === "code") {
    for (const name of ["files", "folders", "assets"]) {
      const target = live.getMap(name);
      const source = snap.getMap(name);
      [...target.keys()].forEach((k) => target.delete(k));
      source.forEach((v, k) => target.set(k, v instanceof Y.Text ? v.clone() : v));
    }
  } else if (category === "slides" || category === "sheet") {
    const name = category === "sheet" ? "sheets" : "slides";
    const target = live.getArray(name);
    const source = snap.getArray(name);
    target.delete(0, target.length);
    target.insert(
      0,
      source.toArray().map((m) => {
        const copy = (m as Y.Map<unknown>).clone();
        if (category === "sheet") {
          const cells = (m as Y.Map<unknown>).get("cells");
          if (cells instanceof Y.Map) {
            // Snapshot roots belong to the old document. Copy their text into the new sheet.
            copy.set("cells", new Y.Map([...cells.keys()].map((key) => [key, readTextField(cells, key)])));
          }
        }
        return copy;
      })
    );
  } else {
    replaceFragment(live.getXmlFragment(FRAGMENT), snap.getXmlFragment(FRAGMENT));
  }
}
