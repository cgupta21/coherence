/** Server-side render smoke test for the slide drawing components. */
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticSlide } from "../src/components/workspace/slides/SlideView";
import { exportSlidesPdf } from "../src/lib/slides/pdf";
import type { SlideData } from "../src/lib/slides/model";

const slide: SlideData = {
  id: "s", bg: "#102030",
  elements: [
    { id: "a", type: "text", x: 10, y: 20, w: 300, h: 60, text: "Hello <b>world</b>", fontFamily: "Georgia", fontSize: 40, color: "#FFFFFF", bold: true, italic: true, underline: true, align: "center", valign: "middle", fill: "", stroke: "", strokeWidth: 0, radius: 0, src: "" },
    { id: "b", type: "ellipse", x: 0, y: 0, w: 50, h: 50, text: "", fontFamily: "Inter", fontSize: 20, color: "#000", bold: false, italic: false, underline: false, align: "left", valign: "top", fill: "#FF0000", stroke: "#00FF00", strokeWidth: 3, radius: 0, src: "" },
  ],
};
const html = renderToStaticMarkup(<StaticSlide slide={slide} scale={0.5} />);
assert.ok(html.includes("Hello &lt;b&gt;world&lt;/b&gt;"), "text is escaped");
assert.ok(html.includes("font-family:&quot;Georgia&quot;, serif") || html.includes('font-family:"Georgia", serif'), "font stack applied");
assert.ok(html.includes("font-weight:700") && html.includes("font-style:italic") && html.includes("underline"));
assert.ok(html.includes("border-radius:50%") && html.includes("background-color:#FF0000"));
assert.ok(html.includes("width:480px") && html.includes("scale(0.5)"));
assert.equal(typeof exportSlidesPdf, "function");
console.log("slide rendering: ALL PASSED");
