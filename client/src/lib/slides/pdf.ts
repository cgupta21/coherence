import { resolveSrc } from "../media";
import { SLIDE_H, SLIDE_W, cssToString, elementCss, textCss, type SlideData } from "./model";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** PDF = the browser's own "Save as PDF" on one printed page per slide (keeps every language intact). */
export function exportSlidesPdf(title: string, deck: SlideData[]) {
  const pages = deck
    .map((s) => {
      const els = s.elements
        .map((e) => {
          const box = cssToString(elementCss(e));
          if (e.type === "image") return `<div style="${box}"><img src="${esc(resolveSrc(e.src))}" style="width:100%;height:100%;object-fit:fill"></div>`;
          if (e.type === "video" || e.type === "audio")
            return `<div style="${box};display:flex;align-items:center;justify-content:center;background:#111;color:#eee;font:18px sans-serif">${e.type === "video" ? "▶ Video" : "🔊 " + esc(e.text || "Audio")}</div>`;
          return `<div style="${box}"><div style="${cssToString(textCss(e))}">${esc(e.text)}</div></div>`;
        })
        .join("");
      return `<section class="slide" style="background:${esc(s.bg)}">${els}</section>`;
    })
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    @page { size: ${SLIDE_W}px ${SLIDE_H}px; margin: 0; }
    html, body { margin: 0; padding: 0; }
    .slide { position: relative; width: ${SLIDE_W}px; height: ${SLIDE_H}px; overflow: hidden; page-break-after: always; break-after: page; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  </style></head><body>${pages}</body></html>`;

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
