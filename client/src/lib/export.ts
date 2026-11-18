/** Client-side export of the current (synchronised) document. Works offline (pictures need a connection). */
import { fetchMedia, resolveSrc } from "./media";
import { strToU8, zipSync } from "fflate";
import { normalizeFontSize } from "./fontSize";

type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean; strike?: boolean; underline?: boolean; fontSize?: number };
type Block =
  | { t: "h"; level: 1 | 2 | 3; runs: Run[] }
  | { t: "p"; runs: Run[] }
  | { t: "ul"; runs: Run[] }
  | { t: "ol"; n: number; runs: Run[] }
  | { t: "task"; done: boolean; runs: Run[] }
  | { t: "quote"; runs: Run[] }
  | { t: "code"; text: string }
  | { t: "img"; alt: string; src: string };

const safeName = (title: string) => (title.trim() || "Untitled").replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80);

export function download(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function inline(text: string): Run[] {
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"); // [label](url) -> label
  const runs: Run[] = [];
  const re = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) runs.push({ text: text.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**")) runs.push({ text: tok.slice(2, -2), bold: true });
    else if (tok.startsWith("~~")) runs.push({ text: tok.slice(2, -2), strike: true });
    else if (tok.startsWith("`")) runs.push({ text: tok.slice(1, -1), code: true });
    else runs.push({ text: tok.slice(1, -1), italic: true });
    last = m.index! + tok.length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs.length ? runs : [{ text: "" }];
}

export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;
  let code: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ t: "p", runs: inline(para.join(" ")) });
    para = [];
  };
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        blocks.push({ t: "code", text: code.join("\n") });
        code = [];
      } else flush();
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    let m: RegExpMatchArray | null;
    if (!line.trim()) flush();
    else if ((m = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/))) {
      flush();
      blocks.push({ t: "img", alt: m[1], src: m[2] });
    }
    else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      flush();
      blocks.push({ t: "h", level: m[1].length as 1 | 2 | 3, runs: inline(m[2]) });
    } else if ((m = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/))) {
      flush();
      blocks.push({ t: "task", done: m[1].toLowerCase() === "x", runs: inline(m[2]) });
    } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      flush();
      blocks.push({ t: "ul", runs: inline(m[1]) });
    } else if ((m = line.match(/^\s*(\d+)[.)]\s+(.*)$/))) {
      flush();
      blocks.push({ t: "ol", n: Number(m[1]), runs: inline(m[2]) });
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flush();
      blocks.push({ t: "quote", runs: inline(m[1]) });
    } else para.push(line.trim());
  }
  if (inCode) blocks.push({ t: "code", text: code.join("\n") });
  flush();
  return blocks;
}

const plainRuns = (runs: Run[]) => runs.map((r) => r.text).join("");

/** png / jpg / gif / bmp by magic bytes (what Word can embed). */
export function sniffImage(b: Uint8Array): "png" | "jpg" | "gif" | "bmp" | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "gif";
  if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
  return null;
}

async function imageSize(bytes: Uint8Array): Promise<{ w: number; h: number }> {
  try {
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
    return { w: bmp.width, h: bmp.height };
  } catch {
    return { w: 480, h: 320 };
  }
}

/** Markdown file; when the document contains pictures/videos/files they are bundled into a .zip next to it. */
export async function exportMarkdownWithMedia(title: string, md: string) {
  const re = /(!?\[([^\]]*)\]\()(\/api\/media\/[A-Za-z0-9-]+)\)/g;
  const found = [...md.matchAll(re)];
  if (!found.length) return exportMarkdown(title, md);
  const names = new Map<string, string>();
  const files: Record<string, Uint8Array> = {};
  let i = 0;
  for (const m of found) {
    const ref = m[3];
    if (names.has(ref)) continue;
    const label = m[2].replace(/^(Video|Audio|Attachment): /, "").trim() || "file";
    const name = `media/${++i}-${label.replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80)}`;
    names.set(ref, name);
    files[name] = await fetchMedia(ref);
  }
  files["document.md"] = strToU8(md.replace(re, (_all, open, _label, ref) => `${open}${names.get(ref)})`));
  download(`${safeName(title)}.zip`, new Blob([zipSync(files) as BlobPart], { type: "application/zip" }));
}

export function exportMarkdown(title: string, md: string) {
  download(`${safeName(title)}.md`, new Blob([md], { type: "text/markdown;charset=utf-8" }));
}

export function exportTxt(title: string, md: string) {
  const out: string[] = [title, ""];
  for (const b of parseBlocks(md)) {
    if (b.t === "code") out.push(b.text);
    else if (b.t === "h") out.push("", plainRuns(b.runs).toUpperCase());
    else if (b.t === "ul") out.push(`• ${plainRuns(b.runs)}`);
    else if (b.t === "ol") out.push(`${b.n}. ${plainRuns(b.runs)}`);
    else if (b.t === "task") out.push(`${b.done ? "[x]" : "[ ]"} ${plainRuns(b.runs)}`);
    else if (b.t === "quote") out.push(`  “${plainRuns(b.runs)}”`);
    else if (b.t === "img") out.push(`[Image: ${b.alt || "picture"}]`, "");
    else out.push(plainRuns(b.runs), "");
  }
  download(`${safeName(title)}.txt`, new Blob([out.join("\n")], { type: "text/plain;charset=utf-8" }));
}

export async function exportDocx(title: string, md: string, rich?: RichNode) {
  const d = await import("docx");
  const toRuns = (runs: Run[], extra: Record<string, unknown> = {}) =>
    runs.map(
      (r) =>
        new d.TextRun({
          text: r.text,
          bold: r.bold,
          italics: r.italic,
          strike: r.strike,
          underline: r.underline ? {} : undefined,
          size: r.fontSize === undefined ? undefined : Math.round(r.fontSize * 1.5),
          font: r.code ? "Courier New" : undefined,
          ...extra,
        })
    );
  const heading = [d.HeadingLevel.HEADING_1, d.HeadingLevel.HEADING_2, d.HeadingLevel.HEADING_3];
  const children: InstanceType<typeof d.Paragraph>[] = [
    new d.Paragraph({ heading: d.HeadingLevel.TITLE, children: [new d.TextRun({ text: title || "Untitled" })] }),
  ];
  for (const b of rich ? jsonToBlocks(rich) : parseBlocks(md)) {
    if (b.t === "h") children.push(new d.Paragraph({ heading: heading[b.level - 1], children: toRuns(b.runs) }));
    else if (b.t === "ul") children.push(new d.Paragraph({ bullet: { level: 0 }, children: toRuns(b.runs) }));
    else if (b.t === "ol")
      children.push(new d.Paragraph({ numbering: { reference: "ol", level: 0 }, children: toRuns(b.runs) }));
    else if (b.t === "task")
      children.push(new d.Paragraph({ children: [new d.TextRun(b.done ? "☑ " : "☐ "), ...toRuns(b.runs)] }));
    else if (b.t === "quote")
      children.push(
        new d.Paragraph({
          indent: { left: 540 },
          border: { left: { style: d.BorderStyle.SINGLE, size: 12, color: "B86B3C", space: 8 } },
          children: toRuns(b.runs, { italics: true }),
        })
      );
    else if (b.t === "img") {
      try {
        const bytes = await fetchMedia(b.src);
        const kind = sniffImage(bytes);
        if (!kind) throw new Error("This picture format can't be placed in Word");
        const size = await imageSize(bytes);
        const k = Math.min(1, 560 / size.w);
        children.push(
          new d.Paragraph({
            children: [
              new d.ImageRun({
                type: kind,
                data: bytes,
                transformation: { width: Math.max(1, Math.round(size.w * k)), height: Math.max(1, Math.round(size.h * k)) },
                altText: { title: b.alt || "image", description: b.alt || "image", name: b.alt || "image" },
              }),
            ],
          })
        );
      } catch {
        children.push(new d.Paragraph({ children: [new d.TextRun({ text: `[Image: ${b.alt || "picture"}]`, italics: true })] }));
      }
    } else if (b.t === "code")
      b.text.split("\n").forEach((l) =>
        children.push(new d.Paragraph({ children: [new d.TextRun({ text: l, font: "Courier New" })] }))
      );
    else children.push(new d.Paragraph({ spacing: { after: 120 }, children: toRuns(b.runs) }));
  }
  const doc = new d.Document({
    numbering: {
      config: [
        {
          reference: "ol",
          levels: [{ level: 0, format: d.LevelFormat.DECIMAL, text: "%1.", alignment: d.AlignmentType.START }],
        },
      ],
    },
    sections: [{ children }],
  });
  download(`${safeName(title)}.docx`, await d.Packer.toBlob(doc));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const runsHtml = (runs: Run[]) =>
  runs
    .map((r) => {
      let h = esc(r.text);
      if (r.code) h = `<code>${h}</code>`;
      if (r.bold) h = `<strong>${h}</strong>`;
      if (r.italic) h = `<em>${h}</em>`;
      if (r.strike) h = `<s>${h}</s>`;
      if (r.underline) h = `<u>${h}</u>`;
      if (r.fontSize !== undefined) h = `<span style="font-size:${r.fontSize}px">${h}</span>`;
      return h;
    })
    .join("");

/** PDF = the browser's own "Save as PDF" on a clean print layout (keeps every script/language intact). */
export function exportPdf(title: string, md: string, rich?: RichNode) {
  const body = (rich ? jsonToBlocks(rich) : parseBlocks(md))
    .map((b) => {
      switch (b.t) {
        case "h":
          return `<h${b.level}>${runsHtml(b.runs)}</h${b.level}>`;
        case "ul":
          return `<p class="li">• ${runsHtml(b.runs)}</p>`;
        case "ol":
          return `<p class="li">${b.n}. ${runsHtml(b.runs)}</p>`;
        case "task":
          return `<p class="li">${b.done ? "☑" : "☐"} ${runsHtml(b.runs)}</p>`;
        case "quote":
          return `<blockquote>${runsHtml(b.runs)}</blockquote>`;
        case "code":
          return `<pre>${esc(b.text)}</pre>`;
        case "img":
          return `<p><img src="${esc(resolveSrc(b.src))}" alt="${esc(b.alt)}" style="max-width:100%;height:auto"></p>`;
        default:
          return `<p>${runsHtml(b.runs)}</p>`;
      }
    })
    .join("\n");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page { margin: 22mm; }
    body { font: 12pt/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1E1F1D; }
    h1.title { font-size: 24pt; margin: 0 0 16pt; padding-bottom: 8pt; border-bottom: 2px solid #B86B3C; }
    h1 { font-size: 20pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
    blockquote { border-left: 3px solid #B86B3C; margin: 10pt 0; padding-left: 12pt; color: #5C5950; font-style: italic; }
    code, pre { font-family: ui-monospace, Menlo, Consolas, monospace; background: #F4F1EA; }
    pre { padding: 8pt; white-space: pre-wrap; } .li { margin: 2pt 0 2pt 14pt; }
  </style></head><body><h1 class="title">${esc(title || "Untitled")}</h1>${body}</body></html>`;

  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  frame.srcdoc = html;
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) return;
    w.focus();
    w.print();
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}

// ---------- Tiptap JSON -> Markdown (feeds the exporters above) ----------

export interface RichNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: RichNode[];
}

/** Preserve inline formatting for Word/PDF instead of passing it through plain Markdown. */
function jsonToBlocks(doc: RichNode): Block[] {
  const blocks: Block[] = [];
  const runs = (nodes: RichNode[] = []): Run[] => nodes.flatMap((node): Run[] => {
    if (node.type === "hardBreak") return [{ text: "\n" }];
    if (node.type !== "text") return runs(node.content);
    const has = (type: string) => node.marks?.some((mark) => mark.type === type);
    const size = normalizeFontSize(node.marks?.find((mark) => mark.type === "fontSize")?.attrs?.size);
    return [{ text: node.text ?? "", bold: has("bold"), italic: has("italic"), code: has("code"),
      strike: has("strike"), underline: has("underline"), ...(size === null ? {} : { fontSize: size }) }];
  });
  const visit = (node: RichNode, quote = false) => {
    switch (node.type) {
      case "paragraph":
        blocks.push({ t: quote ? "quote" : "p", runs: runs(node.content) });
        break;
      case "heading":
        blocks.push({ t: "h", level: Math.min(3, Math.max(1, Number(node.attrs?.level) || 1)) as 1 | 2 | 3, runs: runs(node.content) });
        break;
      case "bulletList":
      case "orderedList":
      case "taskList":
        (node.content ?? []).forEach((item, index) => {
          const children = item.content ?? [];
          const first = children.find((child) => child.type === "paragraph");
          const text = runs(first?.content);
          if (node.type === "orderedList") blocks.push({ t: "ol", n: index + (Number(node.attrs?.start) || 1), runs: text });
          else if (node.type === "taskList") blocks.push({ t: "task", done: !!item.attrs?.checked, runs: text });
          else blocks.push({ t: "ul", runs: text });
          children.filter((child) => child !== first).forEach((child) => visit(child, quote));
        });
        break;
      case "blockquote":
        (node.content ?? []).forEach((child) => visit(child, true));
        break;
      case "codeBlock":
        blocks.push({ t: "code", text: runs(node.content).map((run) => run.text).join("") });
        break;
      case "image":
        blocks.push({ t: "img", alt: String(node.attrs?.alt || node.attrs?.name || "image"), src: String(node.attrs?.src ?? "") });
        break;
      case "horizontalRule":
        blocks.push({ t: "p", runs: [{ text: "---" }] });
        break;
      case "video":
      case "audio":
      case "attachment":
        blocks.push(...parseBlocks(blockMd(node).join("\n")));
        break;
      default:
        (node.content ?? []).forEach((child) => visit(child, quote));
    }
  };
  visit(doc);
  return blocks;
}

function inlineMd(nodes: RichNode[] = []): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "  \n";
      if (n.type !== "text") return inlineMd(n.content);
      let t = n.text ?? "";
      const has = (m: string) => n.marks?.some((x) => x.type === m);
      if (has("code")) t = `\`${t}\``;
      if (has("bold")) t = `**${t}**`;
      if (has("italic")) t = `*${t}*`;
      if (has("strike")) t = `~~${t}~~`;
      return t;
    })
    .join("");
}

function blockMd(node: RichNode, indent = ""): string[] {
  const c = node.content ?? [];
  switch (node.type) {
    case "paragraph":
      return [indent + inlineMd(c), ""];
    case "heading":
      return [`${"#".repeat(Number(node.attrs?.level ?? 1))} ${inlineMd(c)}`, ""];
    case "bulletList":
    case "orderedList":
    case "taskList": {
      const out: string[] = [];
      c.forEach((item, i) => {
        const marker =
          node.type === "bulletList"
            ? "- "
            : node.type === "orderedList"
            ? `${i + 1}. `
            : `- [${item.attrs?.checked ? "x" : " "}] `;
        const kids = item.content ?? [];
        const first = kids.find((k) => k.type === "paragraph");
        out.push(indent + marker + inlineMd(first?.content));
        kids.filter((k) => k !== first).forEach((k) => out.push(...blockMd(k, indent + "  ").filter(Boolean)));
      });
      return [...out, ""];
    }
    case "blockquote":
      return [...c.flatMap((k) => blockMd(k)).filter(Boolean).map((l) => `> ${l}`), ""];
    case "codeBlock":
      return ["```", c.map((k) => k.text ?? "").join(""), "```", ""];
    case "horizontalRule":
      return ["---", ""];
    case "image":
      return [`![${String(node.attrs?.alt || node.attrs?.name || "image")}](${String(node.attrs?.src ?? "")})`, ""];
    case "video":
      return [`[Video: ${String(node.attrs?.name || "video")}](${String(node.attrs?.src ?? "")})`, ""];
    case "audio":
      return [`[Audio: ${String(node.attrs?.name || "audio")}](${String(node.attrs?.src ?? "")})`, ""];
    case "attachment":
      return [`[Attachment: ${String(node.attrs?.name || "file")}](${String(node.attrs?.src ?? "")})`, ""];
    default:
      return c.flatMap((k) => blockMd(k, indent));
  }
}

export function jsonToMarkdown(doc: RichNode): string {
  return (doc.content ?? []).flatMap((n) => blockMd(n)).join("\n").trim() + "\n";
}
