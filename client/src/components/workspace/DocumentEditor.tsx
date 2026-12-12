"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import * as Y from "yjs";
import { readTextField, textField } from "@/lib/sync/textFields";
import { CollaborativeInput } from "./CollaborativeInput";
import type { Editor } from "@tiptap/react";
import {
  Share2,
  Download,
  Save,
  CheckCircle2,
  Tag,
  Users,
  History,
  CloudOff,
  RefreshCw,
  Lock,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { DocumentItem } from "@/types/workspace";
import { colorFor, type CollabState } from "@/lib/sync/useCollabDoc";
import { SyncProvider } from "@/lib/sync/SyncProvider";
import { download, exportDocx, exportMarkdownWithMedia, exportPdf, exportTxt, jsonToMarkdown, type RichNode } from "@/lib/export";
import { zipProject } from "@/lib/code/files";
import { fetchMedia, mediaPath } from "@/lib/media";
import { exportPptx } from "@/lib/slides/pptx";
import { exportSlidesPdf } from "@/lib/slides/pdf";
import { readDeck } from "@/lib/slides/model";
import { ShareDialog } from "./ShareDialog";
import { HistoryDialog } from "./HistoryDialog";
import { RichEditor } from "./RichEditor";
import { canUseAuthority, workspaceEditor } from "@/lib/anchored/format";
import { anchoredApi } from "@/lib/anchored/api";
import { initialAnchoredState, type AnchoredState } from "@/lib/anchored/state";
import { useAppDialog } from "@/components/common/AppDialog";
import { CodeWorkspace } from "./CodeWorkspace";
import { SlideEditor } from "./SlideEditor";
import { SheetEditor } from "./SheetEditor";
import { exportCsv, exportXlsx, readPlain } from "@/lib/sheet/xlsx";
import { makeEvaluator } from "@/lib/sheet/model";

/** Transaction origin for edits typed by this user (title / tags). */
const LOCAL = "local-edit";
const AnchoredRichEditor = dynamic(() => import("./AnchoredRichEditor").then(module => module.AnchoredRichEditor), { ssr: false });

interface DocumentEditorProps {
  document: DocumentItem | null;
  onUpdateDocument: (updated: Partial<DocumentItem>, opts?: { touch?: boolean }) => void;
  onTriggerToast: (msg: string) => void;
  isOnline: boolean;
  isLight: boolean;
  collabCollapsed?: boolean;
  onToggleCollab?: () => void;
  focusMode?: boolean;
  onToggleFocus?: () => void;
  collab: CollabState;
  currentUserId: string;
  currentUserName: string;
  emptyMessage: string;
  onMembersChanged: () => void;
  forcedOffline?: boolean;
  onFormatChanged?: (id: string) => Promise<void>;
  onAnchoredState?: (id: string, value: AnchoredState) => void;
  onAnchoredTyping?: (handler: (value: boolean) => void) => void;
}

export const DocumentEditor: React.FC<DocumentEditorProps> = ({
  document,
  onUpdateDocument,
  onTriggerToast,
  isOnline,
  isLight,
  collabCollapsed = false,
  onToggleCollab,
  focusMode = false,
  onToggleFocus,
  collab,
  currentUserId,
  currentUserName,
  emptyMessage,
  onMembersChanged,
  forcedOffline = false,
  onFormatChanged,
  onAnchoredState,
  onAnchoredTyping,
}) => {
  const [tagInput, setTagInput] = useState("");
  const [title, setTitle] = useState("");
  const [titleText, setTitleText] = useState<Y.Text>();
  const [tags, setTags] = useState<string[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [sheetName, setSheetName] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [anchored, setAnchored] = useState(initialAnchoredState);
  const [migrating, setMigrating] = useState(false);
  const migrationId = useRef<string>(undefined);
  const { confirmDialog, dialog } = useAppDialog(isLight);
  const editorKind = workspaceEditor(document);

  const updateRef = useRef(onUpdateDocument);
  useEffect(() => {
    updateRef.current = onUpdateDocument;
  });

  const { ydoc, provider, meta, status, hasState, localLoaded, markEditing } = collab;
  const bound = editorKind === "legacy" && !!document && collab.docId === document.id && !!ydoc && !!provider;
  const role = (editorKind === "anchored" ? anchored.role : bound ? collab.role : undefined) ?? document?.role;

  // ---- title + tags live in a shared Y.Map ----
  useEffect(() => {
    if (!meta) return;
    const read = () => {
      const t = meta.get("tags");
      return {
        title: readTextField(meta, "title"),
        tags: Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : [],
      };
    };
    const first = read();
    let previous = first;
    setTitle(first.title);
    setTags(first.tags);
    const onMeta = (tr: Y.Transaction) => {
      if (tr.changed.size === 0) return;
      const v = read();
      if (v.title === previous.title && JSON.stringify(v.tags) === JSON.stringify(previous.tags)) return;
      previous = v;
      setTitle(v.title);
      setTags(v.tags);
      updateRef.current(v, { touch: tr.origin === LOCAL || tr.origin instanceof SyncProvider });
    };
    meta.doc!.on("afterTransaction", onMeta);
    return () => meta.doc!.off("afterTransaction", onMeta);
  }, [meta]);

  const canEdit =
    !!document && role !== "viewer" && bound && localLoaded && status !== "legacy-recovery" && (hasState || status === "synced");

  useEffect(() => {
    setTitleText(meta && canEdit ? textField(meta, "title") : undefined);
  }, [meta, canEdit, title]);

  const handleContent = useCallback((text: string, words: number, touch: boolean) => {
    updateRef.current({ content: text, wordCount: words }, { touch });
  }, []);

  if (!document) {
    return (
      <div
        className={`flex-1 flex items-center justify-center text-[#98958A] ${
          isLight ? "bg-[#FAF8F5]" : "bg-[#101110]"
        }`}
      >
        <div className="text-center max-w-[320px] px-4">
          <p className={`sora text-[16px] font-semibold ${isLight ? "text-[#1E1F1D]" : "text-[#F1EBDD]"}`}>
            No document selected
          </p>
          <p className="text-[13px] mt-1">{emptyMessage}</p>
        </div>
      </div>
    );
  }

  const shownTitle = bound ? title : document.title;
  const shownTags = bound ? tags : document.tags;
  const metadataEditable = editorKind === "anchored" && anchored.canEdit && anchored.connected && isOnline && role !== "viewer";
  const canMigrate = editorKind === "legacy" && canUseAuthority(document) && document.role === "owner" &&
    document.experimentalMigration && (document.category === "doc" || document.category === "note");

  async function migrate() {
    if (!document || !canMigrate || migrating || collab.pendingLocal || status !== "synced") return;
    const sourceId = document.id;
    setMigrating(true);
    try {
      if (!(await confirmDialog({ title: "Enable the experimental editor?",
        description: "Coherence will retain the original version. Anyone with an unsynced legacy draft can still download it for review.",
        confirmLabel: "Migrate document" }))) return;
      await anchoredApi.migrate(sourceId, migrationId.current ??= crypto.randomUUID());
      await onFormatChanged?.(sourceId);
      onTriggerToast("Document migrated to the experimental editor.");
    } catch (error) {
      onTriggerToast(error instanceof Error ? error.message : "Could not migrate this document.");
    } finally { setMigrating(false); }
  }

  async function saveMetadata(value: { title?: string; tags?: string[] }) {
    if (!document || !metadataEditable) return;
    try { updateRef.current(await anchoredApi.metadata(document.id, value)); }
    catch (error) { onTriggerToast(error instanceof Error ? error.message : "Could not save document details."); }
  }

  const setTagList = (next: string[]) => {
    if (editorKind === "anchored") { void saveMetadata({ tags: next }); return; }
    if (!meta || !ydoc || !canEdit) return;
    setTags(next);
    ydoc.transact(() => meta.set("tags", next), LOCAL);
  };

  const handleAddTag = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && tagInput.trim()) {
      e.preventDefault();
      const t = tagInput.trim();
      if (!shownTags.includes(t)) setTagList([...shownTags, t]);
      setTagInput("");
    }
  };
  const handleRemoveTag = (tag: string) => setTagList(shownTags.filter((t) => t !== tag));

  const handleSave = () => {
    if (editorKind === "anchored") {
      onTriggerToast(anchored.recovery ? "Review the draft saved on this device." :
        anchored.status === "Synced" && !anchored.pending ? "All changes are saved and synced." :
          anchored.pending ? "Pending edits are saved on this device." : "Document synchronization is unavailable.");
      return;
    }
    if (status === "legacy-recovery") {
      onTriggerToast("Download this device’s legacy draft for reconciliation.");
      return;
    }
    if (status === "oversized") {
      onTriggerToast("Sync size limit reached. Export your local draft, reduce it, then choose Retry sync.");
      return;
    }
    if (status === "blocked") {
      onTriggerToast("Code sync is blocked. Export the local project ZIP to keep a separate copy.");
      return;
    }
    onTriggerToast(
      status === "synced"
        ? "All changes are saved on this device and synced"
        : "All changes are saved on this device — they will sync when you're back online"
    );
  };

  type ExportKind = "txt" | "md" | "docx" | "pdf" | "zip" | "pptx" | "slides-pdf" | "xlsx" | "csv";
  const runExport = async (kind: ExportKind) => {
    setExportOpen(false);
    try {
      if (kind === "zip") {
        if (!ydoc) return;
        const { data, missing } = await zipProject(ydoc, (ref) => fetchMedia(mediaPath(ref.id)));
        download(`${shownTitle.trim() || "workspace"}.zip`, new Blob([data as BlobPart], { type: "application/zip" }));
        if (missing.length) onTriggerToast(`${missing.length} file${missing.length === 1 ? "" : "s"} could not be downloaded and are not in the ZIP`);
      } else if (kind === "xlsx" || kind === "csv") {
        if (!ydoc) return;
        const sheets = readPlain(ydoc);
        const ev = makeEvaluator(ydoc);
        if (kind === "xlsx") download(`${shownTitle.trim() || "spreadsheet"}.xlsx`, await exportXlsx(sheets, ev));
        else {
          const one = sheets.find((s) => s.name === sheetName) ?? sheets[0];
          download(`${shownTitle.trim() || "spreadsheet"} - ${one.name}.csv`, new Blob([exportCsv(one, ev)], { type: "text/csv;charset=utf-8" }));
        }
      } else if (kind === "pptx" || kind === "slides-pdf") {
        if (!ydoc) return;
        const deck = readDeck(ydoc);
        if (!deck.length) return onTriggerToast("Add a slide first");
        if (kind === "pptx") {
          const { blob, warnings } = await exportPptx(shownTitle, deck, fetchMedia);
          download(`${shownTitle.trim() || "presentation"}.pptx`, blob);
          if (warnings.length) onTriggerToast(warnings.join(" · "));
        }
        else {
          exportSlidesPdf(shownTitle, deck);
          onTriggerToast("Choose “Save as PDF” in the print dialog");
        }
      } else {
        const rich = editor ? editor.getJSON() as RichNode : undefined;
        const md = rich ? jsonToMarkdown(rich) : document.content;
        if (kind === "txt") exportTxt(shownTitle, md);
        else if (kind === "md") await exportMarkdownWithMedia(shownTitle, md);
        else if (kind === "docx") await exportDocx(shownTitle, md, rich);
        else {
          exportPdf(shownTitle, md, rich);
          onTriggerToast("Choose “Save as PDF” in the print dialog");
        }
      }
    } catch (err) {
      onTriggerToast(err instanceof Error ? err.message : "Export failed");
    }
  };

  const category = document.category;
  const exportItems: readonly (readonly [ExportKind, string])[] =
    category === "code"
      ? [["zip", "Download project (.zip)"]]
      : category === "slides"
      ? [["pptx", "PowerPoint (.pptx)"], ["slides-pdf", "PDF (print slides)"]]
      : category === "sheet"
      ? [["xlsx", "Excel (.xlsx) — all sheets"], ["csv", "CSV — current sheet"]]
      : [["pdf", "PDF (print)"], ["docx", "Word (.docx)"], ["md", "Markdown (.md)"], ["txt", "Plain text (.txt)"]];

  const syncLabel = editorKind === "anchored" ? {
    text: anchored.status === "Synced" && !anchored.pending ? "Synced" :
      anchored.status === "Offline" ? "Offline — changes saved locally" : anchored.status,
    color: anchored.status === "Synced" ? "#7A8B6F" : "#B86B3C",
    Icon: anchored.status === "Synced" ? CheckCircle2 : RefreshCw,
  } : {
    offline: { text: "Offline — changes saved locally", color: "#B86B3C", Icon: CloudOff },
    connecting: { text: "Connecting…", color: "#D8C7A5", Icon: RefreshCw },
    syncing: { text: "Syncing…", color: "#D8C7A5", Icon: RefreshCw },
    synced: { text: "Synced", color: "#7A8B6F", Icon: CheckCircle2 },
    blocked: { text: "Code sync blocked", color: "#B86B3C", Icon: CloudOff },
    "legacy-recovery": { text: "Legacy draft requires reconciliation", color: "#B86B3C", Icon: CloudOff },
    oversized: { text: "Sync size limit — export local changes", color: "#B86B3C", Icon: CloudOff },
    "auth-required": { text: "Session expired — sign in to sync local changes", color: "#B86B3C", Icon: CloudOff },
  }[bound ? status : "connecting"];

  const readOnlyReason = editorKind === "unavailable" ? "The editor for this document format is unavailable." : !bound
    ? null
    : role === "viewer"
    ? "View only — you can read live changes but not edit."
    : localLoaded && !hasState && status !== "synced"
    ? "This document isn't on this device yet. Connect once to download it, then it works offline."
    : null;

  const topButton = `flex items-center justify-center gap-1.5 h-10 sm:h-[32px] px-3 rounded-lg border text-[12px] font-medium transition-colors sora ${
    isLight
      ? "border-[rgba(0,0,0,0.1)] bg-white text-[#1E1F1D] hover:bg-black/5"
      : "border-[rgba(241,235,221,0.08)] bg-[#1B1C19] text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)]"
  }`;

  const banner = readOnlyReason ? (
    <div className="flex items-center gap-2 border-b border-[#B86B3C]/30 bg-[#B86B3C]/10 px-3 py-2 text-[12px] text-[#B86B3C]">
      <Lock className="h-3.5 w-3.5 shrink-0" />
      <span>{readOnlyReason}</span>
    </div>
  ) : null;

  // cover, status banner and tags sit above the text, inside the scroll area
  const aboveText = (
    <>
      {document.coverImage && (
        <div className="relative h-[160px] w-full rounded-2xl overflow-hidden mb-6 border border-[rgba(241,235,221,0.08)]">
          <Image
            src={document.coverImage}
            alt="Cover"
            fill
            priority
            sizes="(max-width: 768px) 100vw, 760px"
            className="object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#101110] via-transparent to-transparent opacity-80" />
        </div>
      )}

      {readOnlyReason && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-[#B86B3C]/30 bg-[#B86B3C]/10 px-3 py-2 text-[12px] text-[#B86B3C]">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>{readOnlyReason}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 mb-4 select-none">
        {shownTags.map((tag) => (
          <span
            key={tag}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
              isLight
                ? "bg-[#EDE9E1] text-[#7A4522] border border-[rgba(0,0,0,0.06)]"
                : "bg-[rgba(241,235,221,0.06)] text-[#D8C7A5]"
            }`}
          >
            #{tag}
            {(canEdit || metadataEditable) && (
              <button
                onClick={() => handleRemoveTag(tag)}
                className="hover:text-red-500 ml-0.5 text-[11px]"
                aria-label={`Remove tag ${tag}`}
              >
                ×
              </button>
            )}
          </span>
        ))}
        <div
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${
            isLight ? "border-[rgba(0,0,0,0.1)] bg-white" : "border-[rgba(241,235,221,0.08)] bg-transparent"
          }`}
        >
          <Tag className={`h-3 w-3 ${isLight ? "text-[#6B685F]" : "text-[#98958A]"}`} />
          <input
            type="text"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={handleAddTag}
            placeholder="Add tag + Enter"
            disabled={!(canEdit || metadataEditable)}
            className={`bg-transparent text-[11px] outline-none w-[110px] ${
              isLight
                ? "text-[#1E1F1D] placeholder-[#6B685F]/60"
                : "text-[#F1EBDD] placeholder-[#98958A]/50"
            }`}
          />
        </div>
      </div>
    </>
  );

  return (
    <div
      className={`flex-1 min-w-0 flex flex-col h-full overflow-hidden transition-colors duration-200 ${
        isLight ? "bg-[#FAF8F5] text-[#1E1F1D]" : "bg-[#121311] text-[#F1EBDD]"
      }`}
    >
      {dialog}
      {/* Header */}
      <div
        className={`min-h-[54px] border-b px-3 xl:px-5 gap-2 py-2 sm:py-0 flex flex-col sm:flex-row sm:items-center justify-between shrink-0 ${
          isLight ? "border-[rgba(0,0,0,0.08)] bg-white" : "border-[rgba(241,235,221,0.06)] bg-[#161715]"
        }`}
      >
        <div className="flex items-center gap-3 min-w-0 sm:flex-1">
          {editorKind === "anchored" ? <input key={shownTitle} defaultValue={shownTitle} readOnly={!metadataEditable}
            aria-label="Document title" maxLength={300}
            onBlur={e => { if (e.currentTarget.value !== shownTitle) void saveMetadata({ title: e.currentTarget.value }); }}
            onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
            className="sora text-[15.5px] font-bold bg-transparent border-none outline-none focus:ring-1 focus:ring-[#B86B3C]/50 rounded px-1.5 py-0.5 truncate min-w-0 flex-1 max-w-[420px]"
          /> : <CollaborativeInput
            text={titleText}
            type="text"
            value={titleText ? undefined : shownTitle}
            onEdit={markEditing}
            readOnly={!canEdit}
            placeholder="Untitled Document"
            aria-label="Document title"
            className={`sora text-[15.5px] font-bold bg-transparent border-none outline-none focus:ring-1 focus:ring-[#B86B3C]/50 rounded px-1.5 py-0.5 truncate min-w-0 flex-1 max-w-[420px] ${
              isLight ? "text-[#1E1F1D]" : "text-[#F1EBDD]"
            }`}
          />}
          <div
            className="flex items-center gap-1.5 text-[11px] shrink-0"
            style={{ color: syncLabel.color }}
            aria-live="polite"
            title={syncLabel.text}
          >
            <syncLabel.Icon
              className={`h-3 w-3 ${status === "syncing" || status === "connecting" ? "animate-spin" : ""}`}
            />
            <span className="hidden 2xl:inline whitespace-nowrap">{syncLabel.text}</span>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5 xl:gap-2">
          {bound && status === "oversized" && (
            <button className={topButton} title="Retry after reducing the local document" onClick={() => {
              if (!provider?.retryAfterSizeReduction()) onTriggerToast("Still too large to sync. Export or reduce your local draft.");
            }}>Retry sync</button>
          )}
          <button onClick={handleSave} className={topButton} title="Save status">
            <Save className="h-3.5 w-3.5 text-[#B86B3C]" />
            <span className="hidden 2xl:inline">Save</span>
          </button>

          <button onClick={() => setHistoryOpen(true)} className={topButton} title="Version history">
            <History className="h-3.5 w-3.5 text-[#B86B3C]" />
            <span className="hidden 2xl:inline">History</span>
          </button>
          {canMigrate && <button type="button" className={topButton} onClick={() => void migrate()}
            disabled={migrating || !isOnline || status !== "synced" || collab.pendingLocal}>
            {migrating ? "Migrating…" : "Migrate editor"}
          </button>}

          <div className="relative">
            <button
              onClick={() => setExportOpen((v) => !v)}
              className={topButton}
              title="Export"
              aria-haspopup="menu"
              aria-expanded={exportOpen}
            >
              <Download className="h-3.5 w-3.5 text-[#B86B3C]" />
              <span className="hidden 2xl:inline">Export</span>
            </button>
            {exportOpen && (
              <div
                role="menu"
                className={`absolute right-0 top-[38px] z-50 w-[210px] rounded-xl border p-1 shadow-xl ${
                  isLight
                    ? "border-[rgba(0,0,0,0.1)] bg-white text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.1)] bg-[#1B1C19] text-[#F1EBDD]"
                }`}
              >
                {(
                  exportItems
                ).map(([k, label]) => (
                  <button
                    key={k}
                    role="menuitem"
                    onClick={() => runExport(k)}
                    className="w-full rounded-lg px-3 py-2 text-left text-[12.5px] hover:bg-[#B86B3C]/15"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            onClick={() => setShareOpen(true)}
            className="flex items-center justify-center gap-1.5 h-10 sm:h-[32px] px-3.5 rounded-lg bg-[#B86B3C] text-[12px] font-semibold text-white hover:bg-[#a75f35] transition-colors sora shadow-[0_2px_10px_rgba(184,107,60,0.2)]"
          >
            <Share2 className="h-3.5 w-3.5" />
            <span>Share</span>
          </button>

          {onToggleFocus && (
            <button
              onClick={onToggleFocus}
              title={focusMode ? "Leave focus mode" : "Focus mode — give the editor the whole screen"}
              aria-label={focusMode ? "Leave focus mode" : "Enter focus mode"}
              aria-pressed={focusMode}
              className={`flex items-center justify-center gap-1.5 h-10 sm:h-[32px] px-2.5 rounded-lg border text-[12px] font-medium transition-colors ${
                focusMode
                  ? "border-[#B86B3C] bg-[#B86B3C]/15 text-[#B86B3C]"
                  : isLight
                  ? "border-[rgba(0,0,0,0.1)] bg-white text-[#1E1F1D] hover:bg-black/5"
                  : "border-[rgba(241,235,221,0.08)] bg-[#1B1C19] text-[#F1EBDD] hover:bg-[rgba(241,235,221,0.05)]"
              }`}
            >
              {focusMode ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              <span className="hidden 2xl:inline">{focusMode ? "Exit focus" : "Focus"}</span>
            </button>
          )}
          {onToggleCollab && (
            <button
              onClick={onToggleCollab}
              className={`hidden xl:flex items-center gap-1.5 h-[32px] px-2.5 rounded-lg border text-[12px] font-medium transition-colors ${
                collabCollapsed
                  ? isLight
                    ? "border-[rgba(0,0,0,0.12)] bg-black/5 text-[#6B685F] hover:text-[#1E1F1D]"
                    : "border-[rgba(241,235,221,0.12)] bg-white/5 text-[#98958A] hover:text-[#F1EBDD]"
                  : "border-[#B86B3C]/40 bg-[#B86B3C]/10 text-[#B86B3C]"
              }`}
              title={collabCollapsed ? "Show Collaborators Panel" : "Collapse Collaborators Panel"}
              aria-label="Toggle Collaborators Panel"
            >
              <Users className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline text-[11px]">Collab</span>
            </button>
          )}
        </div>
      </div>

      {bound && status === "blocked" && (
        <div role="alert" className="shrink-0 border-b border-[#B86B3C]/30 bg-[#B86B3C]/10 px-3 py-2 text-[12px] text-[#B86B3C]">
          This code draft could not sync. Export the local project ZIP before reopening or importing it into a new workspace.
        </div>
      )}
      {bound && status === "legacy-recovery" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-[#B86B3C]/30 bg-[#B86B3C]/10 px-3 py-2 text-[12px]">
          <span>This document switched formats. This device’s legacy copy is still available for reconciliation.</span>
          {localLoaded && ydoc && <button type="button" className="underline" onClick={() => {
            const bytes = Y.encodeStateAsUpdate(ydoc);
            download("coherence-legacy-draft.yjs", new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
          }}>Download legacy draft</button>}
        </div>
      )}
      {bound && status === "offline" && (
        <div className="flex items-center gap-2 border-b border-[#B86B3C]/30 bg-[#B86B3C]/10 px-3 py-2 text-[12px] text-[#B86B3C] shrink-0 font-medium">
          <CloudOff className="h-3.5 w-3.5 shrink-0" />
          <span>Offline - changes are saved only on this device</span>
        </div>
      )}

      {/* Toolbar + writing surface */}
      {editorKind === "anchored" ? (
        <AnchoredRichEditor key={document.id} docId={document.id} account={currentUserId} offline={forcedOffline}
          isLight={isLight} onState={value => { setAnchored(value); onAnchoredState?.(document.id, value); }}
          onEditor={setEditor} onContent={(text, words) => handleContent(text, words, false)}
          onMetadata={value => updateRef.current(value, { touch: false })}
          onTyping={handler => onAnchoredTyping?.(handler)} toast={onTriggerToast}>
          {aboveText}
        </AnchoredRichEditor>
      ) : bound && ydoc && provider && category === "code" ? (
        <CodeWorkspace
          key={document.id}
          docId={document.id}
          ydoc={ydoc}
          provider={provider}
          canEdit={canEdit}
          isLight={isLight}
          peers={collab.peers}
          banner={banner}
          onContent={handleContent}
          toast={onTriggerToast}
        />
      ) : bound && ydoc && provider && category === "sheet" ? (
        <SheetEditor
          key={document.id}
          ydoc={ydoc}
          provider={provider}
          canEdit={canEdit}
          isLight={isLight}
          peers={collab.peers}
          banner={banner}
          onContent={handleContent}
          toast={onTriggerToast}
          markEditing={markEditing}
          onSheetChange={setSheetName}
        />
      ) : bound && ydoc && provider && category === "slides" ? (
        <SlideEditor
          key={document.id}
          ydoc={ydoc}
          provider={provider}
          canEdit={canEdit}
          isLight={isLight}
          peers={collab.peers}
          banner={banner}
          onContent={handleContent}
          toast={onTriggerToast}
          markEditing={markEditing}
          docId={document.id}
        />
      ) : bound && ydoc && provider ? (
        <RichEditor
          key={document.id}
          ydoc={ydoc}
          provider={provider}
          user={{ id: currentUserId, name: currentUserName, color: colorFor(currentUserId) }}
          canEdit={canEdit}
          isLight={isLight}
          onContent={handleContent}
          onEditor={setEditor}
          markEditing={markEditing}
          docId={document.id}
          toast={onTriggerToast}
        >
          {aboveText}
        </RichEditor>
      ) : (
        <div className={`flex-1 overflow-y-auto p-4 sm:p-6 lg:p-10 ${isLight ? "coh-light" : "coh-dark"}`}>
          <div className="max-w-[760px] w-full mx-auto">
            {aboveText}
            <div className="coh-prose whitespace-pre-wrap opacity-60">{document.content || "Loading…"}</div>
          </div>
        </div>
      )}

      {/* Status bar */}
      <div
        className={`h-[34px] border-t px-3 xl:px-5 gap-3 flex items-center justify-between text-[11px] shrink-0 overflow-hidden whitespace-nowrap ${
          isLight
            ? "border-[rgba(0,0,0,0.08)] bg-[#EDE9E1] text-[#6B685F]"
            : "border-[rgba(241,235,221,0.06)] bg-[#141513] text-[#98958A]"
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="flex items-center gap-1 font-medium" style={{ color: syncLabel.color }}>
            <CheckCircle2 className="h-3 w-3" />
            {editorKind === "anchored" ? syncLabel.text : status === "synced" ? "Saved on this device & synced" : "Saved on this device"}
          </span>
          <span>•</span>
          <span>{category === "code" ? "Code workspace" : category === "slides" ? "Presentation" : category === "sheet" ? "Spreadsheet" : "Rich text"}</span>
        </div>
        <div className="flex items-center gap-3 min-w-0 truncate">
          <span className="hidden xl:inline truncate">Workspace: {document.workspace}</span>
          <span className="hidden xl:inline">•</span>
          <span className="truncate">Last modified: {document.lastEdited}</span>
        </div>
      </div>

      {shareOpen && (
        <ShareDialog
          docId={document.id}
          role={role ?? document.role}
          currentUserId={currentUserId}
          isLight={isLight}
          isOnline={isOnline}
          onClose={() => setShareOpen(false)}
          onChanged={onMembersChanged}
          toast={onTriggerToast}
        />
      )}
      {historyOpen && (
        <HistoryDialog
          docId={document.id}
          role={role ?? document.role}
          isLight={isLight}
          isOnline={isOnline}
          anchored={editorKind === "anchored" ? anchored : undefined}
          onClose={() => setHistoryOpen(false)}
          toast={onTriggerToast}
        />
      )}
    </div>
  );
};
