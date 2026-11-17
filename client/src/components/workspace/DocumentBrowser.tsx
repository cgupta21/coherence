"use client";

import React from "react";
import {
  FileText,
  Star,
  Clock,
  Trash2,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Users,
  Lock,
  HelpCircle,
} from "lucide-react";
import { DocCategory, DocumentItem } from "@/types/workspace";
import { KindIcon, NewMenu } from "./NewMenu";

interface DocumentBrowserProps {
  documents: DocumentItem[];
  selectedDocId: string;
  onSelectDoc: (id: string) => void;
  onNewDoc: (category: DocCategory) => void;
  onToggleStar: (id: string) => void;
  onDeleteDoc: (id: string) => void;
  activeFilterTitle: string;
  isLight: boolean;
  trashMode?: boolean;
  onRestoreDoc?: (id: string) => void;
  onPurgeDoc?: (id: string) => void;
  loading?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /** pixel width when expanded (drag handle in the page changes it) */
  width?: number;
  maxWidth?: string;
}

export const DocumentBrowser: React.FC<DocumentBrowserProps> = ({
  documents,
  selectedDocId,
  onSelectDoc,
  onNewDoc,
  onToggleStar,
  onDeleteDoc,
  activeFilterTitle,
  isLight,
  trashMode = false,
  onRestoreDoc,
  onPurgeDoc,
  loading = false,
  collapsed = false,
  onToggleCollapse,
  width = 300,
  maxWidth,
}) => {
  if (collapsed) {
    return (
      <div
        role="region" aria-label="Document browser"
        className={`w-[44px] shrink-0 border-r flex flex-col items-center py-3 gap-3 h-full ${
          isLight ? "border-[rgba(0,0,0,0.08)] bg-[#F4F1EA]" : "border-[rgba(241,235,221,0.06)] bg-[#171816]"
        }`}
      >
        <button
          onClick={onToggleCollapse}
          title="Show document list"
          aria-label="Show document list"
          className="h-8 w-8 grid place-items-center rounded-lg text-[#B86B3C] hover:bg-[#B86B3C]/15 transition-colors"
        >
          <PanelLeftOpen className="h-4 w-4" />
        </button>
        <span
          className={`text-[10.5px] font-semibold tracking-wider uppercase sora ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`}
          style={{ writingMode: "vertical-rl" }}
        >
          {activeFilterTitle} · {documents.length}
        </span>
      </div>
    );
  }
  return (
    <div
      role="region" aria-label="Document browser"
      style={{ width, maxWidth }}
      className={`shrink-0 border-r flex flex-col h-full select-none transition-colors duration-200 ${
        isLight
          ? "border-[rgba(0,0,0,0.08)] bg-[#F4F1EA] text-[#1E1F1D]"
          : "border-[rgba(241,235,221,0.06)] bg-[#171816] text-[#F1EBDD]"
      }`}
    >
      {/* Header Bar */}
      <div
        className={`p-4 border-b flex items-center justify-between ${
          isLight
            ? "border-[rgba(0,0,0,0.08)] bg-[#EDE9E1]/80"
            : "border-[rgba(241,235,221,0.06)] bg-[#171816]"
        }`}
      >
        <div>
          <h2 className="sora text-[15px] font-bold tracking-tight">
            {activeFilterTitle}
          </h2>
          <span
            className={`text-[11.5px] ${
              isLight ? "text-[#6B685F]" : "text-[#98958A]"
            }`}
          >
            {documents.length} {documents.length === 1 ? "item" : "items"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {!trashMode && <NewMenu onCreate={onNewDoc} isLight={isLight} variant="compact" />}
          {onToggleCollapse && (
            <button
              onClick={onToggleCollapse}
              title="Hide document list"
              aria-label="Hide document list"
              className={`h-[30px] w-[30px] grid place-items-center rounded-lg transition-colors ${
                isLight ? "text-[#6B685F] hover:bg-black/5" : "text-[#98958A] hover:bg-white/8"
              } hover:text-[#B86B3C]`}
            >
              <PanelLeftClose className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Document Items List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5 no-scrollbar">
        {documents.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center p-6 text-center text-[#98958A]">
            <FileText className="h-10 w-10 text-[rgba(241,235,221,0.15)] mb-3" />
            <p className="text-[13px] font-medium text-[#F1EBDD]">
              {loading ? "Loading…" : trashMode ? "Trash is empty" : "No documents found"}
            </p>
            {!loading && !trashMode && (
              <>
                <p className="text-[11.5px] mt-1 text-[#98958A]/80">
                  Create a new document or quick note to get started.
                </p>
                <button
                  onClick={() => onNewDoc("doc")}
                  className="mt-4 px-3.5 py-1.5 rounded-lg bg-[#B86B3C] text-[12px] font-medium text-[#F1EBDD] hover:bg-[#a75f35] transition-colors"
                >
                  Create Document
                </button>
              </>
            )}
          </div>
        ) : (
          documents.map((doc) => {
            const isSelected = selectedDocId === doc.id;
            const isShared = doc.role !== "owner" || (doc.collaboratorCount ?? 0) > 0;
            const sharingKnown = isShared || doc.collaboratorCount !== undefined || doc.pendingCreate;
            const sharingLabel = isShared ? "Shared" : sharingKnown ? "Personal" : "Sharing unknown";
            const sharingDescription = isShared
              ? doc.role !== "owner"
                ? `Shared by ${doc.ownerName}. You have ${doc.role} access.`
                : `Shared with ${doc.collaboratorCount} collaborator${doc.collaboratorCount === 1 ? "" : "s"}, including those currently offline.`
              : sharingKnown ? "Only you have access to this document." : "Reconnect to check who has access to this document.";

            return (
              <div
                key={doc.id}
                data-document-id={doc.id}
                onClick={() => onSelectDoc(doc.id)}
                className={`relative group rounded-xl p-3 cursor-pointer transition-all border ${
                  isSelected
                    ? isLight
                      ? "bg-white border-[#B86B3C] shadow-sm"
                      : "bg-[#1E201D] border-[#B86B3C]/40 shadow-md"
                    : isLight
                    ? "bg-white/60 border-transparent hover:bg-white hover:border-[rgba(0,0,0,0.06)]"
                    : "bg-[#1A1B18]/70 border-transparent hover:bg-[#1E201D]/70 hover:border-[rgba(241,235,221,0.06)]"
                }`}
              >
                {/* Title & Star */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <KindIcon category={doc.category} className="h-3.5 w-3.5 shrink-0" />
                    <h3
                      className={`text-[13px] font-semibold truncate sora ${
                        isLight ? "text-[#1E1F1D]" : "text-[#F1EBDD]"
                      }`}
                    >
                      {doc.title || "Untitled Document"}
                    </h3>
                  </div>

                  {trashMode ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onRestoreDoc?.(doc.id);
                        }}
                        className="p-1 rounded text-[#7A8B6F] hover:bg-[#7A8B6F]/15 transition-colors"
                        title="Restore"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onPurgeDoc?.(doc.id);
                        }}
                        className="p-1 rounded text-red-400 hover:bg-red-500/10 transition-colors"
                        title="Delete forever"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleStar(doc.id);
                      }}
                      title={doc.starred ? "Remove from starred" : "Add to starred"}
                      aria-label={doc.starred ? "Remove from starred" : "Add to starred"}
                      aria-pressed={!!doc.starred}
                      className={`p-1 rounded transition-colors ${
                        doc.starred
                          ? "text-[#B86B3C]"
                          : isLight
                          ? "text-[#6B685F]/40 hover:text-[#1E1F1D]"
                          : "text-[#98958A]/40 hover:text-[#98958A]"
                      }`}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          doc.starred ? "fill-[#B86B3C]" : ""
                        }`}
                      />
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteDoc(doc.id);
                      }}
                      className="p-1 rounded text-[#98958A]/30 hover:text-red-400 hover:bg-red-500/10 transition-colors opacity-0 group-hover:opacity-100"
                      title="Delete document"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  )}
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  <span
                    data-sharing-status={isShared ? "shared" : sharingKnown ? "personal" : "unknown"}
                    title={sharingDescription}
                    aria-label={`${sharingLabel}: ${sharingDescription}`}
                    className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                      isShared
                        ? isLight ? "bg-[#5C7A9A]/12 text-[#385777]" : "bg-[#5C7A9A]/15 text-[#9CB8D5]"
                        : isLight ? "bg-black/5 text-[#6B685F]" : "bg-white/5 text-[#A5A296]"
                    }`}
                  >
                    {isShared ? <Users className="h-3 w-3" aria-hidden="true" /> : sharingKnown ? <Lock className="h-3 w-3" aria-hidden="true" /> : <HelpCircle className="h-3 w-3" aria-hidden="true" />}
                    {sharingLabel}
                  </span>
                </div>
                {/* Excerpt Snippet */}
                <p
                  className={`mt-1.5 text-[11.5px] line-clamp-2 leading-[1.45] ${
                    isLight ? "text-[#5C5950]" : "text-[#98958A]"
                  }`}
                >
                  {doc.content.trim() || "No content yet..."}
                </p>

                {/* Meta footer: workspace + time */}
                <div
                  className={`mt-2.5 flex items-center justify-between text-[11px] ${
                    isLight ? "text-[#6B685F]" : "text-[#98958A]/70"
                  }`}
                >
                  <span
                    className={`truncate max-w-[130px] font-medium ${
                      isLight ? "text-[#7A4522]" : "text-[#D8C7A5]/80"
                    }`}
                  >
                    {doc.workspace}
                  </span>
                  {doc.role !== "owner" && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-[#5C7A9A]" title={`Shared by ${doc.ownerName}`}>
                      <Users className="h-3 w-3" />
                      {doc.role}
                    </span>
                  )}
                  {doc.pendingCreate && (
                    <span className="text-[10px] text-[#B86B3C]" title="Will be created on the server when you are back online">
                      not synced
                    </span>
                  )}
                  <div className="flex items-center gap-1 shrink-0">
                    <Clock className="h-3 w-3" />
                    <span>{doc.lastEdited}</span>
                  </div>
                </div>

                {/* Tags preview */}
                {doc.tags && doc.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {doc.tags.slice(0, 2).map((tag) => (
                      <span
                        key={tag}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                          isLight
                            ? "bg-[#EDE9E1] text-[#7A4522]"
                            : "bg-[rgba(241,235,221,0.05)] text-[#98958A]"
                        }`}
                      >
                        #{tag}
                      </span>
                    ))}
                    {doc.tags.length > 2 && (
                      <span
                        className={`text-[10px] ${
                          isLight ? "text-[#6B685F]" : "text-[#98958A]"
                        }`}
                      >
                        +{doc.tags.length - 2}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
