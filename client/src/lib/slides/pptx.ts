import { strFromU8, unzipSync } from "fflate";
import type PptxGenJS from "pptxgenjs";
import { SLIDE_H, SLIDE_W, newId, type ElementData, type SlideData } from "./model";
import { MEDIA_PREFIX } from "../media";
import { sniffImage } from "../export";

const IN_PER_PX = 10 / SLIDE_W; // 960 px == 10 in  (16:9, 10 × 5.625 in)
const hex = (c: string, fallback = "000000") => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (m) return m[1].toUpperCase();
  const s = /^#?([0-9a-f]{3})$/i.exec(c.trim());
  return s ? s[1].split("").map((ch) => ch + ch).join("").toUpperCase() : fallback;
};
const inch = (px: number) => Math.round(px * IN_PER_PX * 1000) / 1000;

// ======================= EXPORT =======================
/** Add the deck to a PptxGenJS instance (works with the browser and Node builds). */
export function buildPptx(pptx: PptxGenJS, deck: SlideData[], title: string) {
  pptx.defineLayout({ name: "COHERENCE_16x9", width: 10, height: 5.625 });
  pptx.layout = "COHERENCE_16x9";
  pptx.title = title;
  pptx.company = "Coherence";

  for (const s of deck) {
    const slide = pptx.addSlide();
    slide.background = { color: hex(s.bg, "FFFFFF") };
    for (const e of s.elements) {
      const box = { x: inch(e.x), y: inch(e.y), w: inch(e.w), h: inch(e.h) };
      if (e.type === "image") {
        if (e.src.startsWith("data:")) slide.addImage({ data: e.src.slice(5), ...box });
        continue;
      }
      if (e.type === "rect" || e.type === "ellipse") {
        const ST = pptx.ShapeType;
        const shape = e.type === "ellipse" ? ST.ellipse : e.radius > 0 ? ST.roundRect : ST.rect;
        slide.addShape(shape, {
          ...box,
          fill: e.fill ? { color: hex(e.fill) } : { type: "none" },
          line: e.stroke && e.strokeWidth > 0 ? { color: hex(e.stroke), width: e.strokeWidth * 0.75 } : { type: "none" },
          ...(e.type === "rect" && e.radius > 0 ? { rectRadius: Math.min(0.5, inch(e.radius) / Math.max(0.01, Math.min(box.w, box.h))) } : {}),
        });
        if (!e.text.trim()) continue;
      }
      const lines = e.text.split("\n");
      slide.addText(
        lines.map((line, i) => ({ text: line, options: { breakLine: i < lines.length - 1 } })),
        {
          ...box,
          fontFace: e.fontFamily,
          fontSize: Math.round(e.fontSize * 0.75 * 10) / 10,
          color: hex(e.color),
          bold: e.bold,
          italic: e.italic,
          underline: e.underline ? { style: "sng" } : undefined,
          align: e.align,
          valign: e.valign === "middle" ? "middle" : e.valign,
          margin: [4, 7, 4, 7],
          // plain text boxes may carry their own fill/border; shapes were drawn above
          ...(e.type === "text" && e.fill ? { fill: { color: hex(e.fill) } } : {}),
          ...(e.type === "text" && e.stroke && e.strokeWidth > 0 ? { line: { color: hex(e.stroke), width: e.strokeWidth * 0.75 } } : {}),
        }
      );
    }
  }
}

/**
 * Build a .pptx. Pictures stored on the server are downloaded and embedded; video and audio clips can't be
 * embedded by the PowerPoint writer, so they are left out and reported in `warnings`.
 */
export async function exportPptx(
  title: string,
  deck: SlideData[],
  fetchBytes?: (src: string) => Promise<Uint8Array>
): Promise<{ blob: Blob; warnings: string[] }> {
  let clips = 0;
  let lost = 0;
  const prepared: SlideData[] = [];
  for (const slide of deck) {
    const elements: ElementData[] = [];
    for (const el of slide.elements) {
      if (el.type === "video" || el.type === "audio") {
        clips++;
        continue;
      }
      if (el.type === "image" && el.src.startsWith(MEDIA_PREFIX)) {
        try {
          const bytes = await fetchBytes!(el.src);
          const kind = sniffImage(bytes);
          if (!kind) throw new Error("format");
          elements.push({ ...el, src: `data:image/${kind === "jpg" ? "jpeg" : kind};base64,${toBase64(bytes)}` });
        } catch {
          lost++;
        }
        continue;
      }
      elements.push(el);
    }
    prepared.push({ ...slide, elements });
  }
  const mod = await import("pptxgenjs");
  const Ctor = ((mod as unknown as { default?: unknown }).default ?? mod) as new () => PptxGenJS;
  const pptx = new Ctor();
  buildPptx(pptx, prepared, title);
  const warnings: string[] = [];
  if (clips) warnings.push(`${clips} video/audio clip${clips === 1 ? "" : "s"} can't be embedded in a .pptx and ${clips === 1 ? "was" : "were"} left out`);
  if (lost) warnings.push(`${lost} picture${lost === 1 ? "" : "s"} could not be included (format or connection)`);
  return { blob: (await pptx.write({ outputType: "blob" })) as Blob, warnings };
}

// ======================= IMPORT =======================
export interface ImportedDeck {
  slides: SlideData[];
  warnings: string[];
}
type XmlParser = { parseFromString(xml: string, type: string): Document };

const MAX_IMAGE_BYTES = 1_500_000;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const kids = (el: Element, name: string) =>
  Array.from(el.childNodes).filter((n): n is Element => n.nodeType === 1 && (n as Element).nodeName === name);
const kid = (el: Element | null | undefined, name: string) => (el ? kids(el, name)[0] ?? null : null);
const path = (el: Element | null | undefined, ...names: string[]) => names.reduce<Element | null>((cur, n) => kid(cur, n), el ?? null);
const attrNum = (el: Element | null, a: string) => {
  const v = el?.getAttribute(a);
  return v == null || v === "" ? null : Number(v);
};
function solid(el: Element | null | undefined): string | null {
  const fill = kid(el, "a:solidFill");
  const rgb = kid(fill, "a:srgbClr");
  return rgb?.getAttribute("val") ? "#" + rgb.getAttribute("val")!.toUpperCase() : null;
}
const relsOf = (xml: string | undefined, parser: XmlParser) => {
  const map = new Map<string, string>();
  if (!xml) return map;
  const doc = parser.parseFromString(xml, "text/xml");
  Array.from(doc.getElementsByTagName("Relationship")).forEach((r) => map.set(r.getAttribute("Id") ?? "", r.getAttribute("Target") ?? ""));
  return map;
};
const resolveTarget = (base: string, target: string) => {
  const parts = (target.startsWith("/") ? target.slice(1) : `${base}/${target}`).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p && p !== ".") out.push(p);
  }
  return out.join("/");
};

/** Coherence exports "shape + text" as a shape with a same-sized text box on top; fold them back into one element. */
function mergeShapeText(list: ElementData[]): ElementData[] {
  const out: ElementData[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  for (const el of list) {
    const prev = out[out.length - 1];
    if (
      prev && (prev.type === "rect" || prev.type === "ellipse") && !prev.text && el.type === "text" && !el.fill && !el.stroke &&
      near(prev.x, el.x) && near(prev.y, el.y) && near(prev.w, el.w) && near(prev.h, el.h)
    ) {
      out[out.length - 1] = { ...prev, text: el.text, fontFamily: el.fontFamily, fontSize: el.fontSize, color: el.color, bold: el.bold, italic: el.italic, underline: el.underline, align: el.align, valign: el.valign };
    } else out.push(el);
  }
  return out;
}

/** Best-effort import: text boxes, simple shapes, pictures and solid backgrounds. */
export function parsePptx(data: Uint8Array, parser: XmlParser): ImportedDeck {
  const zip = unzipSync(data);
  const read = (p: string) => (zip[p] ? strFromU8(zip[p]) : undefined);
  const warnings = new Set<string>();

  const pres = read("ppt/presentation.xml");
  if (!pres) throw new Error("This doesn't look like a .pptx file");
  const presDoc = parser.parseFromString(pres, "text/xml");
  const sz = presDoc.getElementsByTagName("p:sldSz")[0];
  const cx = Number(sz?.getAttribute("cx")) || 12192000;
  const cy = Number(sz?.getAttribute("cy")) || 6858000;
  const k = Math.min(SLIDE_W / cx, SLIDE_H / cy); // EMU -> px
  const offX = (SLIDE_W - cx * k) / 2;
  const offY = (SLIDE_H - cy * k) / 2;

  // slide order
  const presRels = relsOf(read("ppt/_rels/presentation.xml.rels"), parser);
  let slidePaths = Array.from(presDoc.getElementsByTagName("p:sldId"))
    .map((s) => presRels.get(s.getAttribute("r:id") ?? ""))
    .filter((t): t is string => !!t)
    .map((t) => resolveTarget("ppt", t));
  if (!slidePaths.length) {
    slidePaths = Object.keys(zip)
      .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
  }

  const slides: SlideData[] = slidePaths.map((slidePath) => {
    const xml = read(slidePath);
    const elements: ElementData[] = [];
    let bg = "#FFFFFF";
    if (xml) {
      const doc = parser.parseFromString(xml, "text/xml");
      const rels = relsOf(read(slidePath.replace("slides/", "slides/_rels/") + ".rels"), parser);
      const bgFill = solid(path(doc.getElementsByTagName("p:bg")[0] ?? null, "p:bgPr"));
      if (bgFill) bg = bgFill;
      else if (doc.getElementsByTagName("p:bg")[0]) warnings.add("Theme or gradient backgrounds were replaced by white");

      const tree = doc.getElementsByTagName("p:spTree")[0];
      const frameOf = (spPr: Element | null) => {
        const xfrm = kid(spPr, "a:xfrm");
        const off = kid(xfrm, "a:off");
        const ext = kid(xfrm, "a:ext");
        if (!off || !ext) return null;
        return {
          x: Math.round((attrNum(off, "x") ?? 0) * k + offX),
          y: Math.round((attrNum(off, "y") ?? 0) * k + offY),
          w: Math.max(8, Math.round((attrNum(ext, "cx") ?? 0) * k)),
          h: Math.max(8, Math.round((attrNum(ext, "cy") ?? 0) * k)),
        };
      };

      for (const node of Array.from(tree?.childNodes ?? []).filter((n): n is Element => n.nodeType === 1)) {
        const name = node.nodeName;
        if (name === "p:sp") {
          const spPr = kid(node, "p:spPr");
          const ph = path(node, "p:nvSpPr", "p:nvPr", "p:ph");
          const phType = ph?.getAttribute("type") ?? (ph ? "body" : "");
          let frame = frameOf(spPr);
          if (!frame) {
            frame =
              phType === "title" || phType === "ctrTitle"
                ? { x: 60, y: 40, w: 840, h: 100 }
                : phType === "subTitle"
                ? { x: 120, y: 160, w: 720, h: 80 }
                : { x: 60, y: 160, w: 840, h: 320 };
          }
          // text
          const paras = kids(kid(node, "p:txBody") ?? node, "a:p");
          const lines: string[] = [];
          let first: Element | null = null;
          let algn = "l";
          paras.forEach((p, i) => {
            if (i === 0) algn = kid(p, "a:pPr")?.getAttribute("algn") ?? "l";
            let line = "";
            for (const c of Array.from(p.childNodes).filter((n): n is Element => n.nodeType === 1)) {
              if (c.nodeName === "a:r") {
                line += kid(c, "a:t")?.textContent ?? "";
                if (!first && (kid(c, "a:t")?.textContent ?? "").length) first = kid(c, "a:rPr");
              } else if (c.nodeName === "a:br") line += "\n";
              else if (c.nodeName === "a:fld") line += kid(c, "a:t")?.textContent ?? "";
            }
            lines.push(line);
          });
          const text = lines.join("\n").replace(/\n+$/, "");
          const fill = spPr?.getElementsByTagName("a:noFill")[0]?.parentNode === spPr ? "" : solid(spPr) ?? "";
          const ln = kid(spPr, "a:ln");
          const stroke = solid(ln) ?? "";
          const strokeWidth = stroke ? Math.round((attrNum(ln, "w") ?? 12700) * k * 10) / 10 : 0;
          if (!text && !fill && !stroke) continue; // empty placeholder
          const geom = kid(spPr, "a:prstGeom")?.getAttribute("prst") ?? "rect";
          const isShape = !!fill || !!stroke || geom === "ellipse";
          const rPr = first as Element | null;
          const ptSize = attrNum(rPr, "sz");
          const defaultPt = phType === "title" || phType === "ctrTitle" ? 40 : phType === "subTitle" ? 24 : 18;
          const body = kid(node, "p:txBody");
          const anchor = kid(body, "a:bodyPr")?.getAttribute("anchor");
          const typeface = kid(rPr, "a:latin")?.getAttribute("typeface") ?? "";
          elements.push({
            id: newId(),
            type: geom === "ellipse" ? "ellipse" : isShape ? "rect" : "text",
            ...frame,
            text,
            fontFamily: typeface && !typeface.startsWith("+") ? typeface : "Calibri",
            fontSize: Math.max(8, Math.round(((ptSize ? ptSize / 100 : defaultPt) * 12700 * k) * 10) / 10),
            color: solid(rPr) ?? (isShape && fill ? "#FFFFFF" : "#1E1F1D"),
            bold: rPr?.getAttribute("b") === "1" || phType === "title" || phType === "ctrTitle",
            italic: rPr?.getAttribute("i") === "1",
            underline: !!rPr?.getAttribute("u") && rPr?.getAttribute("u") !== "none",
            align: algn === "ctr" ? "center" : algn === "r" ? "right" : "left",
            valign: anchor === "ctr" ? "middle" : anchor === "b" ? "bottom" : "top",
            fill,
            stroke,
            strokeWidth,
            radius: geom === "roundRect" ? 16 : 0,
            src: "",
          });
        } else if (name === "p:pic") {
          const spPr = kid(node, "p:spPr");
          const frame = frameOf(spPr);
          const embed = kid(path(node, "p:blipFill"), "a:blip")?.getAttribute("r:embed");
          const target = embed ? rels.get(embed) : undefined;
          if (!frame || !target) continue;
          const mediaPath = resolveTarget("ppt/slides", target);
          const bytes = zip[mediaPath];
          const ext = mediaPath.split(".").pop()?.toLowerCase() ?? "";
          if (!bytes || !MIME[ext]) {
            warnings.add(`Pictures in ${ext.toUpperCase() || "unknown"} format were skipped`);
            continue;
          }
          if (bytes.length > MAX_IMAGE_BYTES) {
            warnings.add("Pictures larger than 1.5 MB were skipped");
            continue;
          }
          elements.push({
            id: newId(), type: "image", ...frame, text: "", fontFamily: "Inter", fontSize: 28, color: "#1E1F1D",
            bold: false, italic: false, underline: false, align: "left", valign: "top",
            fill: "", stroke: "", strokeWidth: 0, radius: 0, src: `data:${MIME[ext]};base64,${toBase64(bytes)}`,
          });
        } else if (name === "p:graphicFrame") {
          warnings.add("Tables, charts and SmartArt are not supported and were skipped");
        } else if (name === "p:grpSp") {
          warnings.add("Grouped objects were skipped — ungroup them in PowerPoint first");
        }
      }
    }
    return { id: newId(), bg, elements: mergeShapeText(elements) };
  });

  if (!slides.length) throw new Error("No slides found in this file");
  return { slides, warnings: [...warnings] };
}
