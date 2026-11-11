/** Round-trip check: deck -> real .pptx (PptxGenJS) -> parsePptx -> same content. Run: npm run test:logic */
import assert from "node:assert/strict";
import PptxGenJS from "pptxgenjs";
import { DOMParser } from "@xmldom/xmldom";
import * as Y from "yjs";
import { buildPptx, parsePptx } from "../src/lib/slides/pptx";
import { cloneSlide, getSlides, readDeck, readSlide, slideFromData, summarizeSlides, type SlideData } from "../src/lib/slides/model";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const deck: SlideData[] = [
  {
    id: "a", bg: "#101110",
    elements: [
      { id: "1", type: "text", x: 80, y: 60, w: 800, h: 100, text: "Hello Coherence\nsecond line", fontFamily: "Georgia", fontSize: 48, color: "#F1EBDD", bold: true, italic: true, underline: true, align: "center", valign: "middle", fill: "", stroke: "", strokeWidth: 0, radius: 0, src: "" },
      { id: "2", type: "rect", x: 100, y: 250, w: 300, h: 150, text: "Box text", fontFamily: "Verdana", fontSize: 24, color: "#FFFFFF", bold: false, italic: false, underline: false, align: "center", valign: "middle", fill: "#B86B3C", stroke: "#000000", strokeWidth: 2, radius: 0, src: "" },
      { id: "3", type: "ellipse", x: 500, y: 250, w: 200, h: 200, text: "", fontFamily: "Inter", fontSize: 20, color: "#000000", bold: false, italic: false, underline: false, align: "left", valign: "top", fill: "#7A8B6F", stroke: "", strokeWidth: 0, radius: 0, src: "" },
      { id: "4", type: "image", x: 740, y: 300, w: 120, h: 120, text: "", fontFamily: "Inter", fontSize: 20, color: "#000000", bold: false, italic: false, underline: false, align: "left", valign: "top", fill: "", stroke: "", strokeWidth: 0, radius: 0, src: PNG },
    ],
  },
  { id: "b", bg: "#FFFFFF", elements: [] },
];

async function main() {
  const pptx = new PptxGenJS();
  buildPptx(pptx, deck, "Test deck");
  const out = (await pptx.write({ outputType: "nodebuffer" })) as Buffer;
  assert.ok(out.length > 2000, "pptx has content");

  const back = parsePptx(new Uint8Array(out), new DOMParser() as never);
  assert.equal(back.slides.length, 2);
  assert.equal(back.slides[0].bg, "#101110");
  assert.equal(back.slides[1].bg, "#FFFFFF");

  const els = back.slides[0].elements;
  const title = els.find((e) => e.text.startsWith("Hello"))!;
  assert.equal(title.text, "Hello Coherence\nsecond line");
  assert.equal(title.fontFamily, "Georgia");
  assert.ok(Math.abs(title.fontSize - 48) < 1.5, `font size ${title.fontSize}`);
  assert.equal(title.bold, true);
  assert.equal(title.italic, true);
  assert.equal(title.underline, true);
  assert.equal(title.align, "center");
  assert.equal(title.valign, "middle");
  assert.equal(title.color, "#F1EBDD");
  assert.ok(Math.abs(title.x - 80) <= 2 && Math.abs(title.w - 800) <= 2, `geometry ${title.x} ${title.w}`);

  const box = els.find((e) => e.text === "Box text")!;
  assert.equal(box.fill, "#B86B3C");
  assert.equal(box.stroke, "#000000");
  assert.ok(els.some((e) => e.type === "ellipse" && e.fill === "#7A8B6F"), "ellipse survives");
  const img = els.find((e) => e.type === "image")!;
  assert.ok(img.src.startsWith("data:image/png;base64,"), "image survives");
  assert.ok(Math.abs(img.w - 120) <= 2);

  // Yjs model helpers
  const doc = new Y.Doc();
  const slides = getSlides(doc);
  deck.forEach((s) => slides.push([slideFromData(s)]));
  assert.equal(readDeck(doc)[0].elements.length, 4);
  assert.equal(readDeck(doc)[0].elements[0].text, "Hello Coherence\nsecond line");
  slides.push([cloneSlide(slides.get(0))]); // a prelim Y.Map can't be read until it is in the doc
  const copy = readSlide(slides.get(2));
  assert.notEqual(copy.id, "a");
  assert.equal(copy.elements.length, 4);
  assert.notEqual(copy.elements[0].id, "1");
  assert.equal(copy.elements[0].text, "Hello Coherence\nsecond line");
  const sum = summarizeSlides(doc);
  assert.equal(sum.count, 3);
  assert.ok(sum.text.includes("Hello Coherence"));

  console.log("slides pptx round-trip + model: ALL PASSED");
}
main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
