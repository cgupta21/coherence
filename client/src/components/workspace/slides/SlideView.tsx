import React from "react";
import { SLIDE_H, SLIDE_W, elementCss, textCss, type ElementData, type SlideData } from "@/lib/slides/model";
import { resolveSrc } from "@/lib/media";

interface ElementViewProps extends React.HTMLAttributes<HTMLDivElement> {
  e: ElementData;
  /** hide the static text (a textarea is drawn on top while editing) */
  hideText?: boolean;
  /** edit = canvas, thumb = slide list (no media loading), present = slideshow (players are live) */
  mode?: "edit" | "thumb" | "present";
}

const mediaBox = { width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#111", color: "#eee", fontSize: 18, gap: 8 } as const;

export const ElementView: React.FC<ElementViewProps> = ({ e, children, hideText, mode = "edit", style, onClick, ...rest }) => (
  <div
    {...rest}
    style={{ ...elementCss(e), ...style }}
    onClick={mode === "present" && (e.type === "video" || e.type === "audio") ? (ev) => ev.stopPropagation() : onClick}
  >
    {e.type === "video" ? (
      mode === "thumb" ? (
        <div style={mediaBox}>▶</div>
      ) : (
        <video
          src={resolveSrc(e.src)}
          controls={mode === "present"}
          preload="metadata"
          muted={mode !== "present"}
          style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000", pointerEvents: mode === "present" ? "auto" : "none" }}
        />
      )
    ) : e.type === "audio" ? (
      mode === "present" ? (
        <audio src={resolveSrc(e.src)} controls preload="metadata" style={{ width: "100%", height: "100%" }} />
      ) : (
        <div style={{ ...mediaBox, fontSize: Math.min(e.fontSize, 22) }}>🔊 {e.text || "Audio"}</div>
      )
    ) : e.type === "image" ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={resolveSrc(e.src)} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "fill", display: "block" }} />
    ) : (
      <div style={{ ...textCss(e), visibility: hideText ? "hidden" : "visible" }}>{e.text}</div>
    )}
    {children}
  </div>
);

/** Read-only slide at any scale (thumbnails, presenter). */
export const StaticSlide: React.FC<{ slide: SlideData; scale: number; mode?: "thumb" | "present" }> = ({ slide, scale, mode = "thumb" }) => (
  <div
    style={{
      width: SLIDE_W * scale,
      height: SLIDE_H * scale,
      position: "relative",
      overflow: "hidden",
      background: slide.bg,
    }}
  >
    <div style={{ width: SLIDE_W, height: SLIDE_H, transform: `scale(${scale})`, transformOrigin: "top left", position: "absolute", left: 0, top: 0 }}>
      {slide.elements.map((e) => (
        <ElementView key={e.id} e={e} mode={mode} />
      ))}
    </div>
  </div>
);
