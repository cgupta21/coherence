"use client";

import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { SLIDE_H, SLIDE_W, type SlideData } from "@/lib/slides/model";
import { StaticSlide } from "./SlideView";

/** Full-screen slideshow. → / Space / click = next, ← = back, Esc = exit. */
export const Presenter: React.FC<{ deck: SlideData[]; start: number; onClose: () => void }> = ({ deck, start, onClose }) => {
  const [index, setIndex] = useState(Math.min(start, Math.max(0, deck.length - 1)));
  const [size, setSize] = useState({ w: 1280, h: 720 });

  useEffect(() => {
    const measure = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    const el = document.documentElement;
    el.requestFullscreen?.().catch(() => {});
    const onFs = () => {
      if (!document.fullscreenElement) onClose();
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    };
  }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) {
        e.preventDefault();
        setIndex((i) => Math.min(deck.length - 1, i + 1));
      } else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deck.length, onClose]);

  const scale = Math.min(size.w / SLIDE_W, size.h / SLIDE_H);
  const slide = deck[index];

  return (
    <div
      className="fixed inset-0 z-[200] bg-black grid place-items-center select-none cursor-pointer"
      onClick={() => setIndex((i) => Math.min(deck.length - 1, i + 1))}
    >
      {slide && <StaticSlide slide={slide} scale={scale} mode="present" />}
      <button
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="absolute top-3 right-3 rounded-full bg-white/10 p-2 text-white/70 hover:bg-white/20 hover:text-white"
        aria-label="Exit presentation"
      >
        <X className="h-4 w-4" />
      </button>
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 text-[12px] text-white/50">
        {index + 1} / {deck.length}
      </div>
    </div>
  );
};
