"use client";

import React, { useState } from "react";
import Image from "next/image";
import { OBJECTIVES } from "@/constants/landing-data";

export const MockupEditor: React.FC = () => {
  const [objectives, setObjectives] = useState(OBJECTIVES);

  const toggleObjective = (index: number) => {
    setObjectives((prev) =>
      prev.map((obj, i) =>
        i === index ? { ...obj, checked: !obj.checked } : obj
      )
    );
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-[#1E1F1C]">
      {/* Editor Top Bar */}
      <div className="flex h-12 items-center justify-between gap-2 border-b border-[rgba(241,235,221,0.06)] px-3 sm:px-4">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button className="flex items-center gap-1.5 sm:gap-2 rounded-[10px] border border-[rgba(241,235,221,0.08)] bg-[#1B1C19] px-3 py-1 text-[11.5px] sm:text-[12.5px] text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)] transition-colors shrink-0">
            <span className="h-4 w-4 rounded bg-[#B86B3C] grid place-items-center text-[9px] font-bold text-white shrink-0">
              P
            </span>
            <span className="truncate">Project Plan</span>
            <svg
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#98958A"
              className="shrink-0"
            >
              <path d="M6 9l6 6 6-6" strokeWidth="1.5" />
            </svg>
          </button>

          <span className="hidden xl:flex items-center gap-1.5 text-[11px] text-[#7A8B6F] shrink-0">
            <span className="h-1.5 w-1.5 rounded-full bg-[#7A8B6F]" />
            Synced
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden sm:flex -space-x-1.5">
            <div className="h-5 w-5 sm:h-6 sm:w-6 rounded-full border-2 border-[#1E1F1C] bg-[#D8C7A5] text-[9px] sm:text-[10px] grid place-items-center font-bold text-[#101110]">
              A
            </div>
            <div className="h-5 w-5 sm:h-6 sm:w-6 rounded-full border-2 border-[#1E1F1C] bg-[#7A8B6F] text-[9px] sm:text-[10px] grid place-items-center font-bold text-white">
              R
            </div>
            <div className="h-5 w-5 sm:h-6 sm:w-6 rounded-full border-2 border-[#1E1F1C] bg-[#B86B3C] text-[9px] sm:text-[10px] grid place-items-center font-bold text-white">
              S
            </div>
          </div>

          <button className="h-8 shrink-0 rounded-lg bg-[#B86B3C] px-3.5 text-[11.5px] font-medium text-white hover:bg-[#a75f35] transition-colors whitespace-nowrap">
            Share
          </button>
        </div>
      </div>

      {/* Editor Formatting Toolbar */}
      <div className="flex items-center gap-2 border-b border-[rgba(241,235,221,0.06)] px-4 py-2">
        <button className="flex items-center gap-1 rounded-md bg-[rgba(241,235,221,0.08)] px-2.5 py-1 text-[11px] text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.12)] transition-colors">
          Paragraph <span className="opacity-50">▼</span>
        </button>

        <div className="h-4 w-px bg-[rgba(241,235,221,0.08)]" />

        <div className="flex items-center gap-1 text-[#98958A]">
          <button className="grid h-6 w-6 place-items-center rounded hover:bg-[rgba(241,235,221,0.06)] hover:text-[#F1EBDD] text-[12px] font-bold transition-colors">
            B
          </button>
          <button className="grid h-6 w-6 place-items-center rounded hover:bg-[rgba(241,235,221,0.06)] hover:text-[#F1EBDD] italic text-[12px] transition-colors">
            I
          </button>
          <button className="grid h-6 w-6 place-items-center rounded hover:bg-[rgba(241,235,221,0.06)] hover:text-[#F1EBDD] underline text-[12px] transition-colors">
            U
          </button>
        </div>
      </div>

      {/* Editor Content Scroll Area */}
      <div className="flex-1 overflow-y-auto p-6">
        <h2 className="sora text-[22px] font-semibold tracking-[-0.02em] text-[#F1EBDD]">
          Project Plan
        </h2>

        <p className="mt-2 text-[12.5px] leading-[1.6] text-[#98958A]">
          A comprehensive outline for achieving project goals, defining roles,
          responsibilities, and timelines.
        </p>

        {/* Objectives Section */}
        <div className="mt-6">
          <h3 className="text-[13px] font-semibold text-[#F1EBDD]">Objectives</h3>
          <div className="mt-3 space-y-2.5">
            {objectives.map((item, index) => (
              <label
                key={index}
                onClick={() => toggleObjective(index)}
                className="flex items-center gap-3 text-[12.5px] text-[#D8C7A5]/90 cursor-pointer group select-none"
              >
                <span
                  className={`grid h-[18px] w-[18px] place-items-center rounded-[5px] border ${
                    item.checked
                      ? "bg-[#B86B3C] border-[#B86B3C]"
                      : "border-[rgba(241,235,221,0.2)] bg-transparent group-hover:border-[rgba(241,235,221,0.35)]"
                  } transition-colors`}
                >
                  {item.checked && (
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="white"
                      strokeWidth="2"
                    >
                      <path d="M2 6l3 3 5-5" />
                    </svg>
                  )}
                </span>
                <span className={item.checked ? "line-through opacity-60" : ""}>
                  {item.text}
                </span>
              </label>
            ))}
          </div>
        </div>

        {/* Inspiration Media Card */}
        <div className="mt-6 overflow-hidden rounded-[14px] border border-[rgba(241,235,221,0.08)] bg-[#181916]">
          <div className="relative h-[170px] w-full">
            <Image
              src="/image_20261007_225227.jpg"
              alt="Mountain"
              fill
              priority
              loading="eager"
              className="object-cover"
              sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 600px"
            />
          </div>
          <div className="flex items-center justify-between px-3 py-2.5">
            <div className="flex items-center gap-2 text-[11px] text-[#98958A]">
              <div className="h-5 w-5 rounded-full bg-[#D8C7A5] grid place-items-center text-[9px] font-bold text-[#101110]">
                A
              </div>
              Inspiration • 2.4 MB
            </div>
            <div className="flex gap-1">
              <span className="h-1 w-1 rounded-full bg-[#98958A]/50" />
              <span className="h-1 w-1 rounded-full bg-[#98958A]/50" />
              <span className="h-1 w-1 rounded-full bg-[#98958A]/50" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
