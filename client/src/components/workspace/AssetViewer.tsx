"use client";

import React, { useEffect, useState } from "react";
import { Download, File as FileIcon, FileText } from "lucide-react";
import { formatBytes, kindOf, mediaPath, resolveSrc } from "@/lib/media";
import type { AssetRef } from "@/lib/code/files";
import { MediaWidthInput } from "./MediaWidthInput";

/** API responses forbid framing. A local PDF blob lets the browser's PDF viewer display authenticated bytes. */
function PdfPreview({ src, name }: { src: string; name: string }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = "";
    void (async () => {
      try {
        const response = await fetch(src, { credentials: "include", cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Could not load the PDF");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(new Blob([blob], { type: "application/pdf" }));
        setUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);
  if (failed) return <p className="text-[13px]">This PDF couldn&apos;t be loaded. Try downloading it.</p>;
  if (!url) return <p className="text-[13px]" role="status">Loading PDF…</p>;
  return <iframe src={url} title={name} className="h-full w-full rounded-lg border-0 bg-white" />;
}

/** Shows a non-text file from a code workspace: picture, video, audio, PDF — or a download card for anything else. */
export const AssetViewer: React.FC<{ path: string; asset: AssetRef; isLight: boolean }> = ({ path, asset, isLight }) => {
  const kind = kindOf(asset.mime, asset.name);
  const src = resolveSrc(mediaPath(asset.id));
  const [dims, setDims] = useState<string>("");
  const [broken, setBroken] = useState(false);
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";

  return (
    <div className="h-full flex flex-col min-h-0">
      <div className={`shrink-0 flex items-center justify-between gap-3 px-4 h-[38px] border-b text-[12px] ${muted} ${isLight ? "border-black/10" : "border-white/10"}`}>
        <span className="truncate" title={path}>
          {path} · {formatBytes(asset.size)} · {asset.mime || "file"}
          {dims ? ` · ${dims}` : ""}
        </span>
        <a
          href={src}
          download={asset.name}
          target="_blank"
          rel="noopener"
          className="flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[#B86B3C] hover:bg-[#B86B3C]/12 shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          Download
        </a>
      </div>
      {(kind === "image" || kind === "video") && (
        <div className={`shrink-0 flex items-center gap-2 px-4 py-1.5 border-b text-[11px] ${muted} ${isLight ? "border-black/10" : "border-white/10"}`}>
          <label className="flex items-center gap-2">
            Preview width (px)
            <MediaWidthInput min={80} max={2000} value={previewWidth} allowAuto
              label="Media preview width (pixels)" onCommit={setPreviewWidth}
              className="w-20 rounded border border-current/20 bg-transparent px-1.5 py-1 outline-none" />
          </label>
          <button type="button" className="text-[#B86B3C]" onClick={() => setPreviewWidth(null)}>Reset preview size</button>
        </div>
      )}
      <div
        className="flex-1 min-h-0 overflow-auto grid place-items-center p-4"
        style={
          kind === "image"
            ? {
                backgroundImage: isLight
                  ? "linear-gradient(45deg,#e6e2d8 25%,transparent 25%),linear-gradient(-45deg,#e6e2d8 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e6e2d8 75%),linear-gradient(-45deg,transparent 75%,#e6e2d8 75%)"
                  : "linear-gradient(45deg,#1b1c1a 25%,transparent 25%),linear-gradient(-45deg,#1b1c1a 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#1b1c1a 75%),linear-gradient(-45deg,transparent 75%,#1b1c1a 75%)",
                backgroundSize: "20px 20px",
                backgroundPosition: "0 0,0 10px,10px -10px,-10px 0",
              }
            : undefined
        }
      >
        {broken ? (
          <p className={`text-[13px] ${muted}`}>This file can&apos;t be shown right now (offline or removed).</p>
        ) : kind === "image" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={asset.name}
            onError={() => setBroken(true)}
            onLoad={(e) => setDims(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)}
            style={previewWidth ? { width: previewWidth, maxWidth: "none", height: "auto", justifySelf: "start" } : { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
          />
        ) : kind === "video" ? (
          <video src={src} controls preload="metadata" onError={() => setBroken(true)} style={previewWidth ? { width: previewWidth, maxWidth: "none", height: "auto", justifySelf: "start" } : { maxWidth: "100%", maxHeight: "100%" }} />
        ) : kind === "audio" ? (
          <audio src={src} controls preload="metadata" onError={() => setBroken(true)} style={{ width: "min(560px, 100%)" }} />
        ) : kind === "pdf" ? (
          <PdfPreview key={src} src={src} name={asset.name} />
        ) : (
          <div className={`text-center ${muted}`}>
            {asset.mime.startsWith("text/") ? <FileText className="h-12 w-12 mx-auto mb-3 opacity-50" /> : <FileIcon className="h-12 w-12 mx-auto mb-3 opacity-50" />}
            <p className="sora text-[14px] font-semibold">{asset.name}</p>
            <p className="text-[12px] mt-1">No preview for this kind of file — use Download.</p>
          </div>
        )}
      </div>
    </div>
  );
};
