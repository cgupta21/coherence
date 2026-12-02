"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import {
  ChevronDown,
  ChevronRight,
  File as FileIcon,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Eye,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderUp,
  Pencil,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { EditorView } from "@codemirror/view";
import type { SyncProvider } from "@/lib/sync/SyncProvider";
import { SyncProvider as SyncProviderClass } from "@/lib/sync/SyncProvider";
import type { Peer } from "@/lib/sync/useCollabDoc";
import {
  LANG_LABEL,
  LIMITS,
  LOCAL,
  baseName,
  buildTree,
  codeAsset,
  codeEntries,
  codeText,
  createFile,
  createFolder,
  deletePath,
  importFiles,
  isSkippedDir,
  langFromPath,
  normalizePath,
  parentOf,
  renamePath,
  summarizeFiles,
  workspaceMaps,
  type TreeNode,
  type UploadEntry,
} from "@/lib/code/files";
import { CodeEditor } from "./CodeEditor";
import { AssetViewer } from "./AssetViewer";
import { kindOf, uploadMany } from "@/lib/media";
import { FileTransferProgress, useFileTransfers } from "./FileTransferProgress";
import { useAppDialog } from "@/components/common/AppDialog";
import { FontSizeControl } from "@/components/common/FontSizeControl";
import { CODE_FONT_SIZE, normalizeFontSize } from "@/lib/fontSize";

interface Props {
  docId: string;
  ydoc: Y.Doc;
  provider: SyncProvider;
  canEdit: boolean;
  isLight: boolean;
  peers: Peer[];
  banner?: React.ReactNode;
  onContent: (text: string, count: number, touch: boolean) => void;
  toast: (m: string) => void;
}

type Draft = { kind: "file" | "folder"; parent: string } | { kind: "rename"; path: string } | null;

/** Read a dropped folder/file tree (skipping node_modules etc. *before* walking into them). */
async function readDropped(items: DataTransferItemList): Promise<UploadEntry[]> {
  const out: UploadEntry[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string) => {
    if (out.length > 5000) return;
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push({ path: prefix + entry.name, file });
    } else if (entry.isDirectory) {
      if (isSkippedDir(entry.name)) return;
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  };
  const entries = Array.from(items)
    .map((i) => i.webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);
  for (const e of entries) await walk(e, "");
  return out;
}

export const CodeWorkspace: React.FC<Props> = ({ docId, ydoc, provider, canEdit, isLight, peers, banner, onContent, toast }) => {
  const { confirmDialog, dialog } = useAppDialog(isLight);
  const [version, setVersion] = useState(0);
  const [tabs, setTabs] = useState<string[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft>(null);
  const [draftValue, setDraftValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [fontSize, setFontSize] = useState(CODE_FONT_SIZE);
  useEffect(() => {
    try {
      const saved = normalizeFontSize(Number(window.localStorage.getItem("coherence.codeFontSize")));
      if (saved !== null) setFontSize(saved);
    } catch { /* Reading preferences is optional when browser storage is unavailable. */ }
  }, []);
  const changeFontSize = (size: number | null) => {
    const next = normalizeFontSize(size) ?? CODE_FONT_SIZE;
    setFontSize(next);
    try { window.localStorage.setItem("coherence.codeFontSize", String(next)); } catch { /* Keep the session preference. */ }
  };
  const editorViewRef = useRef<EditorView | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const contentRef = useRef(onContent);
  useEffect(() => {
    contentRef.current = onContent;
  });

  const { transfers, startTransfer } = useFileTransfers();
  const [preview, setPreview] = useState(false);
  const [mobileExplorer, setMobileExplorer] = useState(false);
  const [previewText, setPreviewText] = useState("");

  // re-render the explorer when files/folders appear, disappear or move; report a summary for the list view
  useEffect(() => {
    const roots = new Set<unknown>(workspaceMaps(ydoc));
    let timer: ReturnType<typeof setTimeout> | null = null;
    let touch = false;
    const report = () => {
      const s = summarizeFiles(ydoc);
      contentRef.current(s.text, s.count, touch);
      touch = false;
    };
    const onFiles = (tr: Y.Transaction) => {
      const changed = [...tr.changed.keys()];
      const structural = changed.some((type) => roots.has(type));
      if (structural) setVersion((v) => v + 1);
      if (!structural && !changed.some((type) => type instanceof Y.Text)) return;
      if (tr.origin === LOCAL || tr.origin instanceof SyncProviderClass) touch = true;
      if (timer) clearTimeout(timer);
      timer = setTimeout(report, 400);
    };
    ydoc.on("afterTransaction", onFiles);
    setVersion((v) => v + 1);
    return () => {
      ydoc.off("afterTransaction", onFiles);
      if (timer) clearTimeout(timer);
    };
  }, [ydoc]);

  const entries = useMemo(() => codeEntries(ydoc), [ydoc, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const files = useMemo(() => entries.filter(({ kind }) => kind !== "folder"), [entries]);
  const byId = useMemo(() => new Map(files.map((file) => [file.id, file])), [files]);
  const byPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const tree = useMemo(() => buildTree(files.map(({ path }) => path),
    entries.filter(({ kind }) => kind === "folder").map(({ path }) => path)), [entries, files]);

  // Close deleted tabs. Path changes retain the existing selection and editor binding.
  useEffect(() => {
    setTabs((t) => (t.every((id) => byId.has(id)) ? t : t.filter((id) => byId.has(id))));
    setActive((a) => {
      if (a && byId.has(a)) return a;
      const readme = byPath.get("README.md");
      if (readme?.kind === "text") return readme.id;
      return files.filter(({ kind }) => kind === "text").sort((a, b) => a.path.localeCompare(b.path))[0]?.id ?? null;
    });
  }, [byId, byPath, files]);
  useEffect(() => {
    if (active) setTabs((t) => (t.includes(active) ? t : [...t, active]));
  }, [active]);

  // tell friends which file I'm in
  useEffect(() => {
    provider.awareness.setLocalStateField("file", active);
  }, [provider, active]);

  const peersByFile = useMemo(() => {
    const m = new Map<string, Peer[]>();
    peers.forEach((p) => p.file && m.set(p.file, [...(m.get(p.file) ?? []), p]));
    return m;
  }, [peers]);

  const activeEntry = active ? byId.get(active) : undefined;
  const activePath = activeEntry?.path ?? "";
  const activeText = activeEntry?.kind === "text" ? codeText(ydoc, activeEntry.id) : null;
  const activeAsset = activeEntry?.kind === "asset" ? codeAsset(ydoc, activeEntry.id) : undefined;
  const canPreview = /\.(svg|html?)$/i.test(activePath) && !!activeText;

  // live text for the SVG/HTML preview pane
  useEffect(() => {
    if (!activeText || !preview) return;
    const sync = () => setPreviewText(activeText.toString());
    sync();
    activeText.observe(sync);
    return () => activeText.unobserve(sync);
  }, [activeText, preview]);

  // ---------- actions ----------
  const openFile = (path: string) => { setActive(byPath.get(path)?.id ?? null); setMobileExplorer(false); };
  const closeTab = (id: string) => {
    const next = tabs.filter((tab) => tab !== id);
    setTabs(next);
    if (active === id) setActive(next[next.length - 1] ?? null);
  };

  const startDraft = (d: Draft) => {
    if (!canEdit) return toast("You have view-only access to this workspace");
    setDraft(d);
    if (d?.kind === "rename") setDraftValue(baseName(d.path));
    else setDraftValue("");
  };

  const commitDraft = () => {
    if (!draft) return;
    const name = draftValue.trim();
    if (!name) return setDraft(null);
    let error: string | null = null;
    if (draft.kind === "rename") {
      const parent = parentOf(draft.path);
      const target = parent && !name.startsWith("/") ? `${parent}/${name}` : name;
      error = renamePath(ydoc, draft.path, target);
    } else {
      const full = draft.parent ? `${draft.parent}/${name}` : name;
      error = draft.kind === "file" ? createFile(ydoc, full) : createFolder(ydoc, full);
      if (!error && draft.kind === "file") {
        setActive(codeEntries(ydoc).find(({ path }) => path === normalizePath(full))?.id ?? null);
      }
    }
    if (error) toast(error);
    else setDraft(null);
  };

  const remove = async (node: TreeNode) => {
    if (!canEdit) return toast("You have view-only access to this workspace");
    const what = node.type === "folder" ? `the folder “${node.name}” and everything in it` : `“${node.name}”`;
    if (await confirmDialog({ title: node.type === "folder" ? "Delete folder?" : "Delete file?", description: `Delete ${what}? Your collaborators will see it disappear too.`, confirmLabel: "Delete", danger: true })) deletePath(ydoc, node.path);
  };

  const runImport = useCallback(
    async (entries: UploadEntry[]) => {
      if (!canEdit) return toast("You have view-only access to this workspace");
      if (!entries.length) return toast("No files found");
      setBusy(true);
      const transfer = startTransfer(`Reading ${entries.length} file${entries.length === 1 ? "" : "s"}…`);
      try {
        const r = await importFiles(ydoc, entries, async (items) => {
          let done = 0;
          transfer.update(`Uploading ${items.length} file${items.length === 1 ? "" : "s"}…`, 0);
          const out = await uploadMany(docId, items, (count) => { done = count; }, 4, (progress) => {
            const label = progress.phase === "complete" ? "Adding uploaded files…" : progress.phase === "processing" ? "Processing uploaded files…" : `Uploading files (${done}/${items.length})…`;
            transfer.update(label, progress.phase !== "uploading" ? undefined : progress.total ? Math.min(99, Math.round(progress.loaded / progress.total * 100)) : undefined);
          });
          return out;
        });
        const parts = [`Imported ${r.added} file${r.added === 1 ? "" : "s"}`];
        if (r.assetsAdded) parts.push(`${r.assetsAdded} picture/media file${r.assetsAdded === 1 ? "" : "s"}`);
        if (r.updated) parts.push(`updated ${r.updated}`);
        if (r.skipped.length) {
          const why = [...new Set(r.skipped.map((s) => s.reason))].slice(0, 3).join(", ");
          parts.push(`skipped ${r.skipped.length} (${why})`);
        }
        toast(parts.join(" · "));
        const imported = new Set(entries.map((entry) => normalizePath(entry.path)));
        const first = codeEntries(ydoc).find(({ kind, path }) =>
          kind === "text" && imported.has(path) && /readme|main|index/i.test(baseName(path)));
        if (first) setActive(first.id);
      } finally {
        setBusy(false);
        transfer.finish();
      }
    },
    [ydoc, docId, canEdit, toast, startTransfer]
  );

  const onPickFolder = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = "";
    runImport(list.map((f) => ({ path: f.webkitRelativePath || f.name, file: f })));
  };
  const onPickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = "";
    runImport(list.map((f) => ({ path: f.name, file: f })));
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!e.dataTransfer.items?.length) return;
    if (!canEdit) return;
    const transfer = startTransfer("Reading dropped files…");
    try {
      const entries = await readDropped(e.dataTransfer.items);
      transfer.finish();
      await runImport(entries);
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not read the dropped files");
    } finally {
      transfer.finish();
    }
  };

  // ---------- rendering ----------
  const muted = isLight ? "text-[#6B685F]" : "text-[#98958A]";
  const panel = isLight ? "bg-[#F4F1EA] border-[rgba(0,0,0,0.08)]" : "bg-[#161715] border-[rgba(241,235,221,0.06)]";
  const hover = isLight ? "hover:bg-black/5" : "hover:bg-white/5";
  const iconBtn = `p-1.5 rounded-md ${muted} ${hover} hover:text-[#B86B3C] transition-colors disabled:opacity-40`;

  const draftInput = (
    <input
      autoFocus
      value={draftValue}
      onChange={(e) => setDraftValue(e.target.value)}
      onBlur={commitDraft}
      onKeyDown={(e) => {
        if (e.key === "Enter") commitDraft();
        if (e.key === "Escape") setDraft(null);
      }}
      placeholder={draft?.kind === "folder" ? "folder name" : "file name (e.g. main.c)"}
      className={`w-full rounded border px-2 py-1 text-[12px] outline-none focus:ring-1 focus:ring-[#B86B3C] ${
        isLight ? "border-[rgba(0,0,0,0.15)] bg-white" : "border-[rgba(241,235,221,0.15)] bg-[#101110]"
      }`}
    />
  );

  const renderNode = (node: TreeNode, depth: number): React.ReactNode => {
    const pad = { paddingLeft: 8 + depth * 14 };
    if (draft?.kind === "rename" && draft.path === node.path) {
      return (
        <div key={node.path} style={pad} className="py-0.5 pr-2">
          {draftInput}
        </div>
      );
    }
    if (node.type === "folder") {
      const open = !collapsed.has(node.path);
      return (
        <div key={node.path}>
          <div
            data-path={node.path}
            data-kind="folder"
            style={pad}
            className={`group flex items-center gap-1 py-1 pr-1.5 cursor-pointer rounded-md ${hover}`}
            onClick={() =>
              setCollapsed((c) => {
                const n = new Set(c);
                if (n.has(node.path)) n.delete(node.path);
                else n.add(node.path);
                return n;
              })
            }
          >
            {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />}
            {open ? <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#D8C7A5]" /> : <Folder className="h-3.5 w-3.5 shrink-0 text-[#D8C7A5]" />}
            <span className="truncate text-[12.5px] flex-1">{node.name}</span>
            {canEdit && (
              <span className="hidden group-hover:flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                <button className={iconBtn} title="New file here" onClick={() => startDraft({ kind: "file", parent: node.path })}>
                  <FilePlus2 className="h-3 w-3" />
                </button>
                <button className={iconBtn} title="Rename" onClick={() => startDraft({ kind: "rename", path: node.path })}>
                  <Pencil className="h-3 w-3" />
                </button>
                <button className={iconBtn} title="Delete folder" onClick={() => remove(node)}>
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            )}
          </div>
          {open && (
            <>
              {draft && draft.kind !== "rename" && draft.parent === node.path && (
                <div style={{ paddingLeft: 8 + (depth + 1) * 14 }} className="py-0.5 pr-2">
                  {draftInput}
                </div>
              )}
              {node.children.map((c) => renderNode(c, depth + 1))}
            </>
          )}
        </div>
      );
    }
    const fileId = byPath.get(node.path)?.id;
    const here = fileId ? peersByFile.get(fileId) ?? [] : [];
    return (
      <div
        key={fileId}
        data-path={node.path}
        data-file-id={fileId}
        data-kind="file"
        style={pad}
        onClick={() => openFile(node.path)}
        className={`group flex items-center gap-1.5 py-1 pr-1.5 cursor-pointer rounded-md ${
          active === fileId ? "bg-[#B86B3C]/15 text-[#B86B3C]" : hover
        }`}
      >
        {(() => {
          const a = fileId ? codeAsset(ydoc, fileId) : undefined;
          const cls = "h-3.5 w-3.5 shrink-0 ml-[18px]";
          if (!a) return <FileIcon className={cls} />;
          const k = kindOf(a.mime, a.name);
          return k === "image" ? <FileImage className={cls} /> : k === "video" ? <FileVideo className={cls} /> : k === "audio" ? <FileAudio className={cls} /> : k === "pdf" ? <FileText className={cls} /> : <FileIcon className={cls} />;
        })()}
        <span className="truncate text-[12.5px] flex-1">{node.name}</span>
        {here.slice(0, 3).map((p) => (
          <span key={p.clientId} title={`${p.name} is here`} className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
        ))}
        {canEdit && (
          <span className="hidden group-hover:flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
            <button className={iconBtn} title="Rename" onClick={() => startDraft({ kind: "rename", path: node.path })}>
              <Pencil className="h-3 w-3" />
            </button>
            <button className={iconBtn} title="Delete file" onClick={() => remove(node)}>
              <Trash2 className="h-3 w-3" />
            </button>
          </span>
        )}
      </div>
    );
  };

  return (
    <div
      className="flex-1 flex flex-col md:flex-row min-h-0 min-w-0 relative"
      onDragOver={(e) => {
        if (canEdit) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={onDrop}
    >
      {/* hidden pickers */}
      <input
        ref={folderInput}
        type="file"
        multiple
        className="hidden"
        onChange={onPickFolder}
        // @ts-expect-error non-standard but supported by every major browser
        webkitdirectory=""
      />
      <input ref={filesInput} type="file" multiple className="hidden" onChange={onPickFiles} />

      {/* Explorer */}
      <button type="button" aria-label="Toggle file explorer" aria-expanded={mobileExplorer} onClick={() => setMobileExplorer(!mobileExplorer)} className={`md:hidden flex h-10 shrink-0 items-center gap-2 border-b px-3 text-[12px] ${panel}`}><FolderOpen className="h-4 w-4 text-[#B86B3C]" />Files<ChevronDown className="ml-auto h-4 w-4" /></button>
      <aside className={`${mobileExplorer ? "flex" : "hidden"} md:flex w-full md:w-[210px] xl:w-[240px] max-h-[220px] md:max-h-none shrink-0 border-r flex-col min-h-0 ${panel}`}>
        <div className="flex items-center justify-between px-3 h-[40px] shrink-0">
          <span className={`text-[11px] font-semibold tracking-wider uppercase sora ${muted}`}>Explorer</span>
          <div className="flex items-center">
            <button className={iconBtn} title="New file" disabled={!canEdit} onClick={() => startDraft({ kind: "file", parent: "" })}>
              <FilePlus2 className="h-3.5 w-3.5" />
            </button>
            <button className={iconBtn} title="New folder" disabled={!canEdit} onClick={() => startDraft({ kind: "folder", parent: "" })}>
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
            <button className={iconBtn} title="Upload a folder" disabled={!canEdit || busy} onClick={() => folderInput.current?.click()}>
              <FolderUp className="h-3.5 w-3.5" />
            </button>
            <button className={iconBtn} title="Upload files" disabled={!canEdit || busy} onClick={() => filesInput.current?.click()}>
              <Upload className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-1.5 pb-3 select-none">
          {draft && draft.kind !== "rename" && draft.parent === "" && <div className="px-1.5 py-0.5">{draftInput}</div>}
          {tree.length === 0 && !draft ? (
            <div className={`px-3 py-8 text-center text-[12px] leading-relaxed ${muted}`}>
              <FolderUp className="h-8 w-8 mx-auto mb-2 opacity-50" />
              Empty workspace.
              <br />
              Drop a project folder here, or use the buttons above.
            </div>
          ) : (
            tree.map((n) => renderNode(n, 0))
          )}
        </div>

        <div className={`px-3 py-2 text-[10.5px] leading-snug border-t ${muted} ${isLight ? "border-[rgba(0,0,0,0.06)]" : "border-[rgba(241,235,221,0.05)]"}`}>
          {files.length} file{files.length === 1 ? "" : "s"} · up to {LIMITS.maxFiles} files, {LIMITS.maxFileBytes / 1024} KB per text file; pictures, video and PDFs up to 25 MB each. node_modules and .git are skipped.
        </div>
      </aside>

      {/* Editor area */}
      <section className="flex-1 flex flex-col min-w-0 min-h-0">
        {banner}
        <FileTransferProgress transfers={transfers} isLight={isLight} />
        <div
          role="tablist"
          onWheel={(e) => {
            if (e.deltaY !== 0) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
          className={`flex items-end overflow-x-auto toolbar-scroll shrink-0 h-[36px] border-b ${panel}`}
        >
          {tabs.map((id) => {
            const path = byId.get(id)?.path;
            if (!path) return null;
            return (
            <div
              key={id}
              role="tab"
              aria-selected={id === active}
              onClick={() => setActive(id)}
              className={`group flex items-center gap-2 px-3 h-full cursor-pointer text-[12px] whitespace-nowrap border-r ${
                isLight ? "border-[rgba(0,0,0,0.06)]" : "border-[rgba(241,235,221,0.05)]"
              } ${
                id === active
                  ? isLight
                    ? "bg-white text-[#1E1F1D] border-t-2 border-t-[#B86B3C]"
                    : "bg-[#121311] text-[#F1EBDD] border-t-2 border-t-[#B86B3C]"
                  : `${muted} ${hover}`
              }`}
              title={path}
            >
              <span>{baseName(path)}</span>
              <button
                aria-label={`Close ${baseName(path)}`}
                className="opacity-50 hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(id);
                }}
              >
                <X className="h-3 w-3" />
              </button>
            </div>
            );
          })}
        </div>

        <div className={`flex shrink-0 items-center justify-end border-b px-2 py-1 ${panel}`} role="toolbar" aria-label="Code display">
          <FontSizeControl value={fontSize} defaultValue={CODE_FONT_SIZE} onChange={changeFontSize} isLight={isLight}
            disabled={!active || !!activeAsset} allowReset={false} />
        </div>

        <div className={`flex-1 min-h-0 ${isLight ? "bg-white" : "bg-[#121311]"}`}>
          {active && activeAsset ? (
            <AssetViewer key={active} path={activePath} asset={{ ...activeAsset, name: baseName(activePath) }} isLight={isLight} />
          ) : active && activeText ? (
            <div className="h-full flex flex-col md:flex-row min-h-0">
              <div className={preview && canPreview ? "w-full md:w-1/2 min-w-0 h-1/2 md:h-full" : "w-full h-full"}>
                <CodeEditor
                  provider={provider}
                  key={active}
                  ytext={activeText}
                  awareness={provider.awareness}
                  path={activePath}
                  canEdit={canEdit}
                  isLight={isLight}
                  fontSize={fontSize}
                  onCursor={(line, col) => setCursor({ line, col })}
                  onView={(v) => {
                    editorViewRef.current = v;
                  }}
                />
              </div>
              {preview && canPreview && (
                <div
                  className={`w-full md:w-1/2 min-w-0 h-1/2 md:h-full border-l overflow-auto grid place-items-center ${isLight ? "border-black/10 bg-[#F4F1EA]" : "border-white/10 bg-[#0D0E0D]"}`}
                  aria-label="Preview"
                >
                  {/\.svg$/i.test(activePath) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      alt="SVG preview"
                      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewText)}`}
                      style={{ maxWidth: "90%", maxHeight: "90%", background: "repeating-conic-gradient(#8883 0% 25%, transparent 0% 50%) 50% / 20px 20px" }}
                    />
                  ) : (
                    <iframe title="HTML preview (static)" sandbox="" srcDoc={previewText} className="h-full w-full bg-white border-0" />
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className={`h-full grid place-items-center text-center px-6 ${muted}`}>
              <div>
                <FolderUp className="h-10 w-10 mx-auto mb-3 opacity-40" />
                <p className="sora text-[15px] font-semibold">No file open</p>
                <p className="text-[12.5px] mt-1 max-w-[320px]">
                  Pick a file from the explorer, create one, or drop your project folder anywhere on this screen.
                </p>
              </div>
            </div>
          )}
        </div>

        <div
          className={`min-h-[32px] shrink-0 px-3 flex items-center justify-between gap-2 text-[11px] border-t overflow-x-auto whitespace-nowrap ${panel} ${muted}`}
        >
          <span className="flex items-center gap-3">
            <span>{activePath ? (activeAsset ? "Binary file" : LANG_LABEL[langFromPath(activePath)]) : "—"}</span>
            {canPreview && (
              <button
                onClick={() => setPreview((v) => !v)}
                aria-pressed={preview}
                className={`flex items-center gap-1 rounded px-1.5 py-0.5 ${preview ? "bg-[#B86B3C]/20 text-[#B86B3C]" : "hover:text-[#B86B3C]"}`}
                title="Show a live preview next to the code (static — scripts don't run)"
              >
                <Eye className="h-3 w-3" />
                Preview
              </button>
            )}
          </span>
          <span className="flex items-center gap-3">
            {active && peersByFile.get(active)?.length ? (
              <span>{peersByFile.get(active)!.map((p) => p.name.split(" ")[0]).join(", ")} here too</span>
            ) : null}
            {active && !activeAsset && (
              <span>
                Ln {cursor.line}, Col {cursor.col}
              </span>
            )}
          </span>
        </div>
      </section>

      {dragging && canEdit && (
        <div className="absolute inset-0 z-20 grid place-items-center bg-[#B86B3C]/15 border-2 border-dashed border-[#B86B3C] pointer-events-none">
          <div className="rounded-xl bg-[#101110]/90 px-5 py-3 text-[#F1EBDD] sora text-[14px] font-semibold">
            Drop your folder or files to add them
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
};
