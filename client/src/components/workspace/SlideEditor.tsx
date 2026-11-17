"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { CollaborativeInput } from "./CollaborativeInput";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Bold,
  BringToFront,
  ChevronDown,
  ChevronUp,
  Circle,
  Copy,
  FileUp,
  Film,
  Image as ImageIcon,
  Italic,
  Play,
  Plus,
  Redo2,
  SendToBack,
  Square,
  Trash2,
  Type,
  Underline,
  Undo2,
} from "lucide-react";
import { SyncProvider as SyncProviderClass, type SyncProvider } from "@/lib/sync/SyncProvider";
import type { Peer } from "@/lib/sync/useCollabDoc";
import {
  FONT_GROUPS,
  LOCAL,
  SLIDE_H,
  SLIDE_W,
  cloneSlide,
  elementFromData,
  getSlides,
  newId,
  presetElement,
  readDeck,
  readElement,
  readSlide,
  setYText,
  slideFromData,
  summarizeSlides,
  textCss,
  type ElType,
  type ElementData,
} from "@/lib/slides/model";
import { parsePptx } from "@/lib/slides/pptx";
import { uploadMedia, mediaPath, fileMime, kindOf } from "@/lib/media";
import { ElementView, StaticSlide } from "./slides/SlideView";
import { Presenter } from "./slides/Presenter";
import { FileTransferProgress, useFileTransfers } from "./FileTransferProgress";
import { MediaWidthInput } from "./MediaWidthInput";

interface Props {
  ydoc: Y.Doc;
  provider: SyncProvider;
  canEdit: boolean;
  isLight: boolean;
  peers: Peer[];
  banner?: React.ReactNode;
  onContent: (text: string, count: number, touch: boolean) => void;
  toast: (m: string) => void;
  markEditing: () => void;
  docId: string;
}

type Geometry = { x: number; y: number; w: number; h: number };
type Drag = { mode: "move" | "resize"; handle: string; id: string; sx: number; sy: number; orig: Geometry; type: ElType; moved: boolean };

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
const CURSOR: Record<string, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };

const hex6 = (c: string, fb: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : fb);

function slideMap(doc: Y.Doc, id: string | null) {
  return id ? getSlides(doc).toArray().find((s) => s.get("id") === id) : undefined;
}
function elementMap(slide: Y.Map<unknown> | undefined, id: string | null) {
  const arr = slide?.get("elements");
  return id && arr instanceof Y.Array ? (arr.toArray() as Y.Map<unknown>[]).find((e) => e.get("id") === id) : undefined;
}

/** Shrink a picked image so the shared document stays small, then return it as a data URL. */
async function pictureToDataUrl(file: File): Promise<{ src: string; w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise<void>((res, rej) => {
      img.onload = () => res();
      img.onerror = () => rej(new Error("That image couldn't be read"));
      img.src = url;
    });
    const nw = img.naturalWidth || 400;
    const nh = img.naturalHeight || 300;
    let k = Math.min(1, 1280 / Math.max(nw, nh));
    let type = file.type === "image/jpeg" ? "image/jpeg" : "image/png";
    for (let i = 0; i < 8; i++) {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(nw * k));
      c.height = Math.max(1, Math.round(nh * k));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL(type, 0.85);
      if (data.length < 600_000) return { src: data, w: c.width, h: c.height };
      if (i >= 1) type = "image/jpeg"; // big photos: JPEG is far smaller than PNG
      k *= 0.75;
    }
    throw new Error("That image is too large — try a smaller one");
  } finally {
    URL.revokeObjectURL(url);
  }
}

const TB: React.FC<{ isLight: boolean; title: string; onClick: () => void; active?: boolean; disabled?: boolean; children: React.ReactNode }> = ({ isLight, title, onClick, active, disabled, children }) => (
  <button
    title={title}
    aria-label={title}
    aria-pressed={active}
    disabled={disabled}
    onMouseDown={(e) => e.preventDefault()}
    onClick={onClick}
    className={`h-[28px] min-w-[28px] px-1.5 grid place-items-center rounded-md border text-[12px] transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
      active
        ? "border-[#B86B3C] bg-[#B86B3C]/20 text-[#B86B3C]"
        : `border-transparent ${isLight ? "hover:bg-black/5" : "hover:bg-white/10"}`
    }`}
  >
    {children}
  </button>
);
const Sep: React.FC<{ isLight: boolean }> = ({ isLight }) => <span className={`h-5 w-px mx-1 ${isLight ? "bg-black/10" : "bg-white/10"}`} />;

export const SlideEditor: React.FC<Props> = ({ docId, ydoc, provider, canEdit, isLight, peers, banner, onContent, toast, markEditing }) => {
  const slides = useMemo(() => getSlides(ydoc), [ydoc]);
  const [version, setVersion] = useState(0);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const { transfers, startTransfer } = useFileTransfers();
  const closePresentation = useCallback(() => setPresenting(false), []);
  const [scale, setScale] = useState(0.7);
  const [preview, setPreview] = useState<({ id: string } & Geometry) | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const previewRef = useRef<({ id: string } & Geometry) | null>(null);
  const lastDragWrite = useRef<number>(0);
  const undo = useRef<Y.UndoManager | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  const pptxInput = useRef<HTMLInputElement>(null);
  const clipInput = useRef<HTMLInputElement>(null);
  const contentRef = useRef(onContent);
  useEffect(() => {
    contentRef.current = onContent;
  });

  // ---- document -> state ----
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const deck = useMemo(() => readDeck(ydoc), [ydoc, version]);
  const current = deck.find((s) => s.id === currentId) ?? null;
  const sel = current?.elements.find((e) => e.id === selectedId) ?? null;
  const currentIndex = current ? deck.indexOf(current) : -1;

  useEffect(() => {
    const um = new Y.UndoManager(slides, { trackedOrigins: new Set([LOCAL]), captureTimeout: 500 });
    undo.current = um;
    return () => {
      um.destroy();
      undo.current = null;
    };
  }, [slides]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let touch = false;
    const onChange = (_e: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => {
      setVersion((v) => v + 1);
      if (tr.origin === LOCAL || tr.origin instanceof SyncProviderClass) touch = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const s = summarizeSlides(ydoc);
        contentRef.current(s.text, s.count, touch);
        touch = false;
      }, 400);
    };
    slides.observeDeep(onChange);
    setVersion((v) => v + 1);
    return () => {
      slides.unobserveDeep(onChange);
      if (timer) clearTimeout(timer);
    };
  }, [ydoc, slides]);

  useEffect(() => {
    if (!deck.length) setCurrentId(null);
    else if (!deck.some((s) => s.id === currentId)) setCurrentId(deck[0].id);
  }, [deck, currentId]);

  useEffect(() => {
    provider.awareness.setLocalStateField("file", currentId);
    provider.awareness.setLocalStateField("slide", currentId);
    provider.awareness.setLocalStateField("selected", selectedId);
    provider.awareness.setLocalStateField("editing", editingId);
  }, [provider, currentId, selectedId, editingId]);

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setScale(Math.max(0.2, Math.min((r.width - 56) / SLIDE_W, (r.height - 56) / SLIDE_H, 1.6)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ---- editing helpers ----
  const run = useCallback(
    (fn: () => void) => {
      if (!canEdit) {
        toast("You have view-only access to this presentation");
        return;
      }
      ydoc.transact(fn, LOCAL);
      markEditing();
    },
    [ydoc, canEdit, toast, markEditing]
  );

  const patchEl = useCallback(
    (id: string, patch: Partial<ElementData>) =>
      run(() => {
        const m = elementMap(slideMap(ydoc, currentId), id);
        if (!m) return;
        for (const [k, v] of Object.entries(patch)) {
          if (k === "text") {
            const t = m.get("text");
            if (t instanceof Y.Text) setYText(t, String(v));
            else m.set("text", new Y.Text(String(v)));
          } else m.set(k, v);
        }
      }),
    [run, ydoc, currentId]
  );

  const addSlide = () => {
    const id = newId();
    run(() => slides.insert(currentIndex + 1, [slideFromData({ id, bg: current?.bg ?? "#FFFFFF" })]));
    setCurrentId(id);
    setSelectedId(null);
  };
  const duplicateSlide = () => {
    if (!current) return;
    const id = newId(); // (a map that is not in the document yet can't be read back, so choose the id first)
    const copy = cloneSlide(slides.get(currentIndex), id);
    run(() => slides.insert(currentIndex + 1, [copy]));
    setCurrentId(id);
  };
  const deleteSlide = () => {
    if (!current) return;
    run(() => slides.delete(currentIndex, 1));
    setSelectedId(null);
  };
  const moveSlide = (dir: -1 | 1) => {
    const j = currentIndex + dir;
    if (!current || j < 0 || j >= deck.length) return;
    run(() => {
      const data = readSlide(slides.get(currentIndex));
      slides.delete(currentIndex, 1);
      slides.insert(j, [slideFromData(data)]);
    });
  };
  const setBg = (bg: string) =>
    run(() => {
      slideMap(ydoc, currentId)?.set("bg", bg);
    });

  const pushElement = (data: Partial<ElementData> & { type: ElType }) => {
    if (!current) return;
    const id = newId();
    run(() => {
      const arr = slideMap(ydoc, currentId)?.get("elements");
      if (arr instanceof Y.Array) arr.push([elementFromData({ ...data, id })]);
    });
    setSelectedId(id);
    return id;
  };
  const addElement = (type: ElType) => {
    const id = pushElement(presetElement(type));
    if (id && type === "text") setEditingId(id);
  };
  const removeEl = (id: string) =>
    run(() => {
      const arr = slideMap(ydoc, currentId)?.get("elements");
      if (!(arr instanceof Y.Array)) return;
      const i = (arr.toArray() as Y.Map<unknown>[]).findIndex((e) => e.get("id") === id);
      if (i >= 0) arr.delete(i, 1);
    });
  const duplicateEl = (e: ElementData) => pushElement({ ...e, x: e.x + 24, y: e.y + 24 });
  const layer = (id: string, dir: -1 | 1 | "front" | "back") =>
    run(() => {
      const arr = slideMap(ydoc, currentId)?.get("elements");
      if (!(arr instanceof Y.Array)) return;
      const list = arr.toArray() as Y.Map<unknown>[];
      const i = list.findIndex((e) => e.get("id") === id);
      const j = dir === "front" ? list.length - 1 : dir === "back" ? 0 : i + dir;
      if (i < 0 || j < 0 || j >= list.length || i === j) return;
      const data = readElement(list[i]);
      arr.delete(i, 1);
      arr.insert(j, [elementFromData(data)]);
    });

  const onPickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !canEdit || !current) return;
    const transfer = startTransfer(file.name);
    try {
      const mime = fileMime(file);
      if (kindOf(mime, file.name) !== "image") throw new Error("Choose an image file");
      // GIFs (animation), SVGs and big photos stay on the server; small pictures are embedded so they work offline
      if (mime === "image/gif" || mime === "image/svg+xml" || file.size > 2 * 1024 * 1024) {
        const ref = await uploadMedia(docId, file, transfer.upload);
        transfer.update(`Preparing ${file.name}…`);
        const url = URL.createObjectURL(file);
        let dims: { w: number; h: number };
        try {
          dims = await new Promise<{ w: number; h: number }>((res, rej) => {
            const img = new Image();
            img.onload = () => res({ w: img.naturalWidth || 400, h: img.naturalHeight || 300 });
            img.onerror = () => rej(new Error("That image couldn't be read"));
            img.src = url;
          });
        } finally {
          URL.revokeObjectURL(url);
        }
        pushElement(presetElement("image", mediaPath(ref.id), dims));
      } else {
        transfer.update(`Preparing ${file.name}…`);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const pic = await pictureToDataUrl(file);
        pushElement(presetElement("image", pic.src, { w: pic.w, h: pic.h }));
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add the image");
    } finally {
      transfer.finish();
    }
  };

  const onPickClip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !canEdit || !current) return;
    const transfer = startTransfer(file.name);
    try {
      if (kindOf(fileMime(file), file.name) !== "video") throw new Error("Choose a video file");
      const ref = await uploadMedia(docId, file, transfer.upload);
      pushElement(presetElement("video", mediaPath(ref.id)));
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not add the file");
    } finally {
      transfer.finish();
    }
  };

  const onPickPptx = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !canEdit) return;
    const transfer = startTransfer(`Importing ${file.name}…`);
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      const { slides: imported, warnings } = parsePptx(new Uint8Array(await file.arrayBuffer()), new DOMParser());
      const room = Math.max(0, 100 - deck.length);
      run(() => slides.push(imported.slice(0, room).map(slideFromData)));
      toast(
        `Imported ${Math.min(imported.length, room)} slide${imported.length === 1 ? "" : "s"}` +
          (warnings.length ? ` · ${warnings[0]}` : "")
      );
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not read that file");
    } finally {
      transfer.finish();
    }
  };

  // ---- pointer interaction on the canvas ----
  const toSlide = (ev: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: (ev.clientX - r.left) / scale, y: (ev.clientY - r.top) / scale };
  };

  const startDrag = (ev: React.PointerEvent, el: ElementData, mode: "move" | "resize", handle = "") => {
    ev.stopPropagation();
    areaRef.current?.focus({ preventScroll: true });
    setSelectedId(el.id);
    if (editingId === el.id && mode === "move") return;
    setEditingId(null);
    if (!canEdit) return;
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    const p = toSlide(ev);
    drag.current = { mode, handle, id: el.id, sx: p.x, sy: p.y, orig: { x: el.x, y: el.y, w: el.w, h: el.h }, type: el.type, moved: false };
  };

  const moveDrag = (ev: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toSlide(ev);
    const dx = p.x - d.sx;
    const dy = p.y - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < 3 / scale) return;
    d.moved = true;
    let { x, y, w, h } = d.orig;
    if (d.mode === "move") {
      x = d.orig.x + dx;
      y = d.orig.y + dy;
    } else {
      if (d.handle.includes("e")) w = Math.max(16, d.orig.w + dx);
      if (d.handle.includes("w")) {
        w = Math.max(16, d.orig.w - dx);
        x = d.orig.x + d.orig.w - w;
      }
      if (d.handle.includes("s")) h = Math.max(16, d.orig.h + dy);
      if (d.handle.includes("n")) {
        h = Math.max(16, d.orig.h - dy);
        y = d.orig.y + d.orig.h - h;
      }
      if (d.type === "image" && d.handle.length === 2) {
        const ratio = d.orig.w / d.orig.h;
        h = w / ratio;
        if (d.handle.includes("n")) y = d.orig.y + d.orig.h - h;
      }
    }
    const next = { id: d.id, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    previewRef.current = next;
    setPreview(next);

    // Throttle-write geometry to Yjs (every ~80ms) during drag/resize so collaborators see movement live
    if (d.moved) {
      const now = ev.timeStamp;
      if (now - lastDragWrite.current >= 80) {
        lastDragWrite.current = now;
        patchEl(next.id, { x: next.x, y: next.y, w: next.w, h: next.h });
      }
    }
  };

  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    const pv = previewRef.current;
    previewRef.current = null;
    setPreview(null);
    lastDragWrite.current = 0;
    if (d?.moved && pv) patchEl(pv.id, { x: pv.x, y: pv.y, w: pv.w, h: pv.h });
  };

  const onKeyDown = (ev: React.KeyboardEvent) => {
    if (editingId) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (ev.shiftKey) undo.current?.redo();
      else undo.current?.undo();
    } else if (mod && ev.key.toLowerCase() === "y") {
      ev.preventDefault();
      undo.current?.redo();
    } else if (!sel) {
      if (ev.key === "Escape") setSelectedId(null);
    } else if (ev.key === "Delete" || ev.key === "Backspace") {
      ev.preventDefault();
      removeEl(sel.id);
    } else if (mod && ev.key.toLowerCase() === "d") {
      ev.preventDefault();
      duplicateEl(sel);
    } else if (ev.key === "Enter" && !["image", "video"].includes(sel.type)) {
      ev.preventDefault();
      setEditingId(sel.id);
    } else if (ev.key === "Escape") setSelectedId(null);
    else if (ev.key.startsWith("Arrow")) {
      ev.preventDefault();
      const step = ev.shiftKey ? 10 : 1;
      patchEl(sel.id, {
        x: sel.x + (ev.key === "ArrowRight" ? step : ev.key === "ArrowLeft" ? -step : 0),
        y: sel.y + (ev.key === "ArrowDown" ? step : ev.key === "ArrowUp" ? -step : 0),
      });
    }
  };

  // ---- styling ----
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";
  const panel = isLight ? "bg-[#F4F1EA] border-[rgba(0,0,0,0.08)]" : "bg-[#161715] border-[rgba(241,235,221,0.06)]";
  const field = isLight ? "border-[rgba(0,0,0,0.12)] bg-white text-[#1E1F1D]" : "border-[rgba(241,235,221,0.12)] bg-[#101110] text-[#F1EBDD]";
  const canFormat = canEdit && !!sel;
  const canText = canFormat && !["image", "video", "audio"].includes(sel!.type);
  const geom = (e: ElementData): ElementData => (preview && preview.id === e.id ? { ...e, x: preview.x, y: preview.y, w: preview.w, h: preview.h } : e);
  const selG = sel ? geom(sel) : null;
  const hs = 10 / scale;

  return (
    <div className="flex-1 flex flex-col min-h-0 min-w-0">
      <input ref={imageInput} type="file" accept="image/*" className="hidden" onChange={onPickImage} />
      <input ref={clipInput} type="file" accept="video/*" className="hidden" onChange={onPickClip} />
      <input ref={pptxInput} type="file" accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation" className="hidden" onChange={onPickPptx} />
      {banner}

      {/* Toolbar */}
      <div className={`shrink-0 border-b px-2 py-1.5 flex md:flex-wrap items-center gap-0.5 overflow-x-auto toolbar-scroll [&>*]:shrink-0 ${panel}`}>
        <TB isLight={isLight} title="Undo (Ctrl+Z)" disabled={!canEdit} onClick={() => undo.current?.undo()}><Undo2 className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Redo (Ctrl+Y)" disabled={!canEdit} onClick={() => undo.current?.redo()}><Redo2 className="h-3.5 w-3.5" /></TB>
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Add text box" disabled={!canEdit || !current} onClick={() => addElement("text")}><Type className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Add rectangle" disabled={!canEdit || !current} onClick={() => addElement("rect")}><Square className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Add ellipse" disabled={!canEdit || !current} onClick={() => addElement("ellipse")}><Circle className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Add picture (PNG, JPG, GIF, SVG…)" disabled={!canEdit || !current} onClick={() => imageInput.current?.click()}><ImageIcon className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Add video (plays in the slideshow)" disabled={!canEdit || !current} onClick={() => clipInput.current?.click()}><Film className="h-3.5 w-3.5" /></TB>
        {sel && (sel.type === "image" || sel.type === "video") && (
          <label className="flex items-center gap-1 px-1 text-[11px]">
            Width (px)
            <MediaWidthInput key={sel.id} min={20} max={SLIDE_W} value={sel.w} disabled={!canEdit}
              label={`${sel.type === "image" ? "Image" : "Video"} width (pixels)`}
              onCommit={(w) => {
                if (w !== null && w !== sel.w) patchEl(sel.id, { w, h: sel.h * w / sel.w });
              }} className={`h-[28px] w-20 rounded-md border px-1.5 outline-none ${field}`} />
            <span className="text-[10px] opacity-70">or drag a corner</span>
          </label>
        )}
        <Sep isLight={isLight} />
        <select
          aria-label="Font"
          disabled={!canText}
          value={sel?.fontFamily ?? "Inter"}
          onChange={(e) => sel && patchEl(sel.id, { fontFamily: e.target.value })}
          className={`h-[28px] max-w-[140px] rounded-md border px-1.5 text-[12px] outline-none disabled:opacity-35 ${field}`}
        >
          {FONT_GROUPS.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.fonts.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <input
          aria-label="Font size"
          type="number"
          min={8}
          max={200}
          disabled={!canText}
          value={sel ? Math.round(sel.fontSize) : 28}
          onChange={(e) => sel && patchEl(sel.id, { fontSize: Math.min(200, Math.max(8, Number(e.target.value) || 28)) })}
          className={`h-[28px] w-[52px] rounded-md border px-1.5 text-[12px] outline-none disabled:opacity-35 ${field}`}
        />
        <TB isLight={isLight} title="Bold" disabled={!canText} active={sel?.bold} onClick={() => sel && patchEl(sel.id, { bold: !sel.bold })}><Bold className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Italic" disabled={!canText} active={sel?.italic} onClick={() => sel && patchEl(sel.id, { italic: !sel.italic })}><Italic className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Underline" disabled={!canText} active={sel?.underline} onClick={() => sel && patchEl(sel.id, { underline: !sel.underline })}><Underline className="h-3.5 w-3.5" /></TB>
        <label className="flex items-center gap-1 text-[11px] px-1" title="Text color">
          <span className={muted}>A</span>
          <input type="color" aria-label="Text color" disabled={!canText} value={hex6(sel?.color ?? "", "#1E1F1D")} onChange={(e) => sel && patchEl(sel.id, { color: e.target.value.toUpperCase() })} className="h-[22px] w-[26px] rounded border-0 bg-transparent p-0 disabled:opacity-35" />
        </label>
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Align left" disabled={!canText} active={sel?.align === "left"} onClick={() => sel && patchEl(sel.id, { align: "left" })}><AlignLeft className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align center" disabled={!canText} active={sel?.align === "center"} onClick={() => sel && patchEl(sel.id, { align: "center" })}><AlignCenter className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align right" disabled={!canText} active={sel?.align === "right"} onClick={() => sel && patchEl(sel.id, { align: "right" })}><AlignRight className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align top" disabled={!canText} active={sel?.valign === "top"} onClick={() => sel && patchEl(sel.id, { valign: "top" })}><AlignVerticalJustifyStart className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align middle" disabled={!canText} active={sel?.valign === "middle"} onClick={() => sel && patchEl(sel.id, { valign: "middle" })}><AlignVerticalJustifyCenter className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Align bottom" disabled={!canText} active={sel?.valign === "bottom"} onClick={() => sel && patchEl(sel.id, { valign: "bottom" })}><AlignVerticalJustifyEnd className="h-3.5 w-3.5" /></TB>
        <Sep isLight={isLight} />
        <label className="flex items-center gap-1 text-[11px] px-1" title="Fill color">
          <span className={muted}>Fill</span>
          <input type="color" aria-label="Fill color" disabled={!canFormat || sel?.type === "image"} value={hex6(sel?.fill ?? "", "#FFFFFF")} onChange={(e) => sel && patchEl(sel.id, { fill: e.target.value.toUpperCase() })} className="h-[22px] w-[26px] rounded border-0 bg-transparent p-0 disabled:opacity-35" />
        </label>
        <TB isLight={isLight} title="No fill" disabled={!canFormat || sel?.type === "image"} onClick={() => sel && patchEl(sel.id, { fill: "" })}>
          <span className="text-[10px] font-semibold">∅</span>
        </TB>
        <label className="flex items-center gap-1 text-[11px] px-1" title="Border color">
          <span className={muted}>Line</span>
          <input
            type="color"
            aria-label="Border color"
            disabled={!canFormat}
            value={hex6(sel?.stroke ?? "", "#000000")}
            onChange={(e) => sel && patchEl(sel.id, { stroke: e.target.value.toUpperCase(), strokeWidth: sel.strokeWidth || 2 })}
            className="h-[22px] w-[26px] rounded border-0 bg-transparent p-0 disabled:opacity-35"
          />
        </label>
        <input
          aria-label="Border width"
          title="Border width"
          type="number"
          min={0}
          max={24}
          disabled={!canFormat}
          value={sel ? sel.strokeWidth : 0}
          onChange={(e) => sel && patchEl(sel.id, { strokeWidth: Math.min(24, Math.max(0, Number(e.target.value) || 0)) })}
          className={`h-[28px] w-[46px] rounded-md border px-1.5 text-[12px] outline-none disabled:opacity-35 ${field}`}
        />
        <Sep isLight={isLight} />
        <TB isLight={isLight} title="Bring to front" disabled={!canFormat} onClick={() => sel && layer(sel.id, "front")}><BringToFront className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Send to back" disabled={!canFormat} onClick={() => sel && layer(sel.id, "back")}><SendToBack className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Duplicate (Ctrl+D)" disabled={!canFormat} onClick={() => sel && duplicateEl(sel)}><Copy className="h-3.5 w-3.5" /></TB>
        <TB isLight={isLight} title="Delete (Del)" disabled={!canFormat} onClick={() => sel && removeEl(sel.id)}><Trash2 className="h-3.5 w-3.5" /></TB>
        <Sep isLight={isLight} />
        <label className="flex items-center gap-1 text-[11px] px-1" title="Slide background">
          <span className={muted}>Bg</span>
          <input type="color" aria-label="Slide background" disabled={!canEdit || !current} value={hex6(current?.bg ?? "", "#FFFFFF")} onChange={(e) => setBg(e.target.value.toUpperCase())} className="h-[22px] w-[26px] rounded border-0 bg-transparent p-0 disabled:opacity-35" />
        </label>
        <TB isLight={isLight} title="Import a .pptx file" disabled={!canEdit} onClick={() => pptxInput.current?.click()}><FileUp className="h-3.5 w-3.5" /></TB>
        <button
          onClick={() => setPresenting(true)}
          disabled={!deck.length}
          className="ml-auto flex items-center gap-1.5 h-[28px] px-3 rounded-md bg-[#B86B3C] text-white text-[12px] font-semibold hover:bg-[#a75f35] disabled:opacity-40 sora"
          title="Start slideshow"
        >
          <Play className="h-3 w-3" />
          Present
        </button>
      </div>

      <FileTransferProgress transfers={transfers} isLight={isLight} />
      <div className="slide-editor-body flex-1 flex flex-col md:flex-row min-h-0 min-w-0">
        {/* Slide list */}
        <aside className={`slide-filmstrip w-full md:w-[132px] xl:w-[160px] shrink-0 border-r flex flex-col min-h-0 ${panel}`}>
          <div className="flex items-center justify-between px-2 h-[34px] shrink-0">
            <span className={`text-[10.5px] font-semibold tracking-wider uppercase sora ${muted}`}>Slides · {deck.length}</span>
            <button disabled={!canEdit} onClick={addSlide} title="New slide" className="p-1 rounded text-[#B86B3C] hover:bg-[#B86B3C]/15 disabled:opacity-35">
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <div className={`flex items-center justify-center gap-0.5 pb-1.5 shrink-0 ${muted}`}>
            <TB isLight={isLight} title="Move slide up" disabled={!canEdit || currentIndex <= 0} onClick={() => moveSlide(-1)}><ChevronUp className="h-3.5 w-3.5" /></TB>
            <TB isLight={isLight} title="Move slide down" disabled={!canEdit || currentIndex < 0 || currentIndex >= deck.length - 1} onClick={() => moveSlide(1)}><ChevronDown className="h-3.5 w-3.5" /></TB>
            <TB isLight={isLight} title="Duplicate slide" disabled={!canEdit || !current} onClick={duplicateSlide}><Copy className="h-3.5 w-3.5" /></TB>
            <TB isLight={isLight} title="Delete slide" disabled={!canEdit || !current} onClick={deleteSlide}><Trash2 className="h-3.5 w-3.5" /></TB>
          </div>
          <div className="slide-thumbnails flex md:block gap-3 overflow-x-auto md:overflow-y-auto px-2 pb-3 md:space-y-2 max-md:max-h-[90px]">
            {deck.map((s, i) => {
              const here = peers.filter((p) => p.file === s.id);
              return (
                <button
                  key={s.id}
                  onClick={() => {
                    setCurrentId(s.id);
                    setSelectedId(null);
                    setEditingId(null);
                  }}
                  className="w-[112px] md:w-full shrink-0 text-left block"
                  aria-label={`Slide ${i + 1}`}
                  data-slide={s.id}
                >
                  <div className="flex items-start gap-1.5">
                    <span className={`text-[10.5px] w-3 text-right mt-1 ${muted}`}>{i + 1}</span>
                    <div className={`relative rounded overflow-hidden border-2 ${s.id === currentId ? "border-[#B86B3C]" : isLight ? "border-[rgba(0,0,0,0.1)]" : "border-[rgba(241,235,221,0.1)]"}`}>
                      <StaticSlide slide={s} scale={(132 - 36) / SLIDE_W + (typeof window !== "undefined" && window.innerWidth >= 1280 ? 28 / SLIDE_W : 0)} />
                      {here.length > 0 && (
                        <span className="absolute right-1 top-1 flex gap-0.5">
                          {here.slice(0, 3).map((p) => (
                            <span key={p.clientId} title={`${p.name} is here`} className="h-2 w-2 rounded-full border border-white/60" style={{ backgroundColor: p.color }} />
                          ))}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Canvas */}
        <div
          ref={areaRef}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={() => {
            setSelectedId(null);
            setEditingId(null);
          }}
          className={`flex-1 min-w-0 min-h-0 grid place-items-center overflow-auto outline-none ${isLight ? "bg-[#E9E5DC]" : "bg-[#0D0E0D]"}`}
        >
          {current ? (
            <div
              ref={stageRef}
              style={{ width: SLIDE_W * scale, height: SLIDE_H * scale, position: "relative", boxShadow: "0 8px 40px rgba(0,0,0,0.35)" }}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerDownCapture={() => areaRef.current?.focus({ preventScroll: true })}
              onClick={() => {
                if (!drag.current) {
                  setSelectedId(null);
                  setEditingId(null);
                }
              }}
            >
              <div style={{ width: SLIDE_W, height: SLIDE_H, transform: `scale(${scale})`, transformOrigin: "top left", position: "absolute", left: 0, top: 0 }}>
                {/* slide surface (clips content) */}
                <div style={{ position: "absolute", inset: 0, overflow: "hidden", background: current.bg }}>
                  {current.elements.map((raw) => {
                    const e = geom(raw);
                    const editing = editingId === e.id;
                    return (
                      <ElementView
                        key={e.id}
                        data-element={e.id}
                        e={e}
                        hideText={editing}
                        style={{ cursor: canEdit ? (editing ? "text" : "move") : "default" }}
                        onPointerDown={(ev) => startDrag(ev, raw, "move")}
                        onPointerMove={moveDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        onClick={(ev) => ev.stopPropagation()}
                        onDoubleClick={() => canEdit && !["image", "video"].includes(raw.type) && setEditingId(raw.id)}
                      >
                        {editing && (
                          <CollaborativeInput
                            multiline
                            text={elementMap(slideMap(ydoc, currentId), raw.id)!.get("text") as Y.Text}
                            autoFocus
                            aria-label="Edit text"
                            onFocus={(ev) => {
                              if (raw.text === "Click to edit text") ev.currentTarget.select();
                            }}
                            onEdit={markEditing}
                            onBlur={() => setEditingId(null)}
                            onKeyDown={(ev) => {
                              ev.stopPropagation();
                              if (ev.key === "Escape") setEditingId(null);
                            }}
                            onPointerDown={(ev) => ev.stopPropagation()}
                            style={{
                              ...textCss(e),
                              position: "absolute",
                              inset: 0,
                              border: 0,
                              outline: "none",
                              resize: "none",
                              background: "transparent",
                              overflow: "hidden",
                              display: "block",
                            }}
                          />
                        )}
                      </ElementView>
                    );
                  })}
                </div>

                {/* remote collaborator selections & editing carets */}
                {current.elements.map((raw) => {
                  const e = geom(raw);
                  const peerSelected = peers.filter(
                    (p) => (p.slide === currentId || p.file === currentId) && p.selected === e.id
                  );
                  const peerEditing = peers.filter(
                    (p) => (p.slide === currentId || p.file === currentId) && p.editingElement === e.id
                  );
                  if (peerSelected.length === 0 && peerEditing.length === 0) return null;

                  return (
                    <div key={`collab-${e.id}`}>
                      {peerSelected.map((p) => (
                        <div
                          key={`sel-${p.clientId}`}
                          style={{
                            position: "absolute",
                            left: e.x,
                            top: e.y,
                            width: e.w,
                            height: e.h,
                            outline: `${1.5 / scale}px solid ${p.color}`,
                            pointerEvents: "none",
                            zIndex: 15,
                          }}
                        >
                          <span
                            style={{
                              position: "absolute",
                              top: -18 / scale,
                              left: 0,
                              background: p.color,
                              color: "#101110",
                              fontSize: Math.max(10, 11 / scale),
                              padding: `0 ${4 / scale}px`,
                              borderRadius: 3 / scale,
                              whiteSpace: "nowrap",
                              fontWeight: 600,
                            }}
                          >
                            {p.name.split(" ")[0]}
                          </span>
                        </div>
                      ))}
                      {peerEditing.map((p) => (
                        <div
                          key={`edit-${p.clientId}`}
                          style={{
                            position: "absolute",
                            left: e.x,
                            top: e.y,
                            width: e.w,
                            height: e.h,
                            background: `${p.color}15`,
                            border: `1.5px dashed ${p.color}`,
                            pointerEvents: "none",
                            zIndex: 20,
                          }}
                        >
                          <div
                            style={{
                              position: "absolute",
                              top: 2,
                              left: 2,
                              display: "flex",
                              alignItems: "center",
                              gap: 2,
                            }}
                          >
                            <span
                              style={{
                                width: 2,
                                height: 14 / scale,
                                backgroundColor: p.color,
                              }}
                            />
                            <span
                              style={{
                                background: p.color,
                                color: "#101110",
                                fontSize: Math.max(9, 10 / scale),
                                padding: "0 4px",
                                borderRadius: 2,
                                fontWeight: 600,
                              }}
                            >
                              {p.name.split(" ")[0]}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })}

                {/* selection frame + resize handles (outside the clip so edge handles stay visible) */}
                {selG && !editingId && (
                  <div style={{ position: "absolute", left: selG.x, top: selG.y, width: selG.w, height: selG.h, outline: `${1.5 / scale}px solid #B86B3C`, pointerEvents: "none" }}>
                    {canEdit &&
                      HANDLES.map((h) => (
                        <div
                          key={h}
                          data-handle={h}
                          onPointerDown={(ev) => startDrag(ev, sel!, "resize", h)}
                          onPointerMove={moveDrag}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                          style={{
                            position: "absolute",
                            width: hs,
                            height: hs,
                            background: "#fff",
                            border: `${1.5 / scale}px solid #B86B3C`,
                            borderRadius: 2 / scale,
                            pointerEvents: "auto",
                            cursor: CURSOR[h],
                            left: h.includes("w") ? -hs / 2 : h.includes("e") ? selG.w - hs / 2 : selG.w / 2 - hs / 2,
                            top: h.includes("n") ? -hs / 2 : h.includes("s") ? selG.h - hs / 2 : selG.h / 2 - hs / 2,
                          }}
                        />
                      ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className={`text-center px-6 ${muted}`}>
              <p className="sora text-[15px] font-semibold">No slides yet</p>
              <p className="text-[12.5px] mt-1">Add a slide, or import an existing .pptx file.</p>
              {canEdit && (
                <button onClick={addSlide} className="mt-4 px-4 py-2 rounded-lg bg-[#B86B3C] text-white text-[13px] font-semibold hover:bg-[#a75f35] sora">
                  Add first slide
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {presenting && <Presenter deck={deck} start={Math.max(0, currentIndex)} onClose={closePresentation} />}
    </div>
  );
};
