"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import TextAlign from "@tiptap/extension-text-align";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { IndexeddbPersistence } from "y-indexeddb";
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Code,
  List,
  ListOrdered,
  CheckSquare,
  Heading1,
  Heading2,
  Quote,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Undo2,
  Redo2,
  Image as ImageIcon,
  Video,
  Paperclip,
} from "lucide-react";
import type { SyncProvider } from "@/lib/sync/SyncProvider";
import { flushRichInput, protectComposition } from "@/lib/sync/pendingInput";
import { countWords, fragmentText } from "@/lib/richText";
import { FontSize } from "@/lib/richFontSize";
import { normalizeFontSize, RICH_FONT_SIZE } from "@/lib/fontSize";
import { FontSizeControl } from "@/components/common/FontSizeControl";
import { mediaExtensions } from "@/lib/richMedia";
import { kindOf, uploadMedia } from "@/lib/media";
import { FileTransferProgress, useFileTransfers } from "./FileTransferProgress";

interface Props {
  ydoc: Y.Doc;
  provider: SyncProvider;
  user: { id: string; name: string; color: string };
  canEdit: boolean;
  isLight: boolean;
  /** rendered above the text inside the scroll area (cover image, banner, tags) */
  children?: React.ReactNode;
  onContent: (text: string, words: number, touch: boolean) => void;
  onEditor: (editor: Editor | null) => void;
  markEditing: () => void;
  docId: string;
  toast: (m: string) => void;
}

function Btn({
  title,
  active,
  disabled,
  onClick,
  isLight,
  children,
}: {
  title: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  isLight: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      // keep the text selection: don't let the button steal focus
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={`h-7 w-7 shrink-0 grid place-items-center rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
        active
          ? "bg-[#B86B3C] text-white"
          : isLight
          ? "text-[#4A473F] hover:bg-black/10 hover:text-[#1E1F1D]"
          : "text-[#98958A] hover:bg-[rgba(241,235,221,0.07)] hover:text-[#F1EBDD]"
      }`}
    >
      {children}
    </button>
  );
}

const Divider = ({ isLight }: { isLight: boolean }) => (
  <div className={`h-4 w-px mx-1 shrink-0 ${isLight ? "bg-black/10" : "bg-[rgba(241,235,221,0.08)]"}`} />
);

export const RichEditor: React.FC<Props> = ({
  ydoc,
  provider,
  user,
  canEdit,
  isLight,
  children,
  onContent,
  onEditor,
  markEditing,
  docId,
  toast,
}) => {
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  // editor props are created once; they call through this ref to always reach the latest upload function
  const uploadRef = useRef<(files: File[]) => void>(() => {});

  const editor = useEditor(
    {
      immediatelyRender: false,
      editable: canEdit,
      extensions: [
        // undo/redo is provided by Collaboration (it must only undo *your own* changes)
        StarterKit.configure({ undoRedo: false, link: false, dropcursor: { color: "#B86B3C", width: 3 } }),
        FontSize,
        TextAlign.configure({ types: ["heading", "paragraph"] }),
        TaskList,
        TaskItem.configure({ nested: true }),
        ...mediaExtensions,
        Placeholder.configure({ placeholder: "Start writing…" }),
        Collaboration.configure({ document: ydoc }),
        CollaborationCaret.configure({ provider, user }),
      ],
      editorProps: {
        attributes: { class: "coh-prose", spellcheck: "true" },
        handleDrop: (_view, event) => {
          const files = Array.from(event.dataTransfer?.files ?? []);
          if (!files.length) return false;
          event.preventDefault();
          uploadRef.current(files);
          return true;
        },
        handlePaste: (_view, event) => {
          const files = Array.from(event.clipboardData?.files ?? []);
          if (!files.length) return false;
          event.preventDefault();
          uploadRef.current(files);
          return true;
        },
      },
      onUpdate: ({ transaction }) => {
        if (!transaction.getMeta(ySyncPluginKey)?.isChangeOrigin) markEditing();
      },
    },
    [ydoc, provider]
  );

  useEffect(() => {
    editor?.setEditable(canEdit);
  }, [editor, canEdit]);

  useEffect(() => {
    if (!editor) return;
    const flush = () => { if (!editor.isDestroyed) flushRichInput(editor.view); };
    const unbind = provider.onBeforeRemoteUpdate(flush);
    const unprotect = protectComposition(provider, editor.view.dom, flush);
    return () => { unprotect(); unbind(); };
  }, [editor, provider]);

  useEffect(() => {
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);

  // keep the document list (preview text, word count, "last edited") in step with the CRDT
  useEffect(() => {
    const frag = ydoc.getXmlFragment("default");
    let frame: number | null = null;
    let touched = false;
    const publish = (touch: boolean) => {
      const text = fragmentText(frag);
      const words = countWords(text);
      setStats({ words, chars: text.replace(/\n/g, "").length });
      onContent(text, words, touch);
    };
    const handler = (_e: unknown, tr: Y.Transaction) => {
      // loading from this device's IndexedDB is not an "edit"
      touched ||= !(tr.origin instanceof IndexeddbPersistence);
      if (frame !== null) return;
      // Rendering and synchronization stay immediate. Expensive full-text preview
      // and statistics work runs once per frame, even during a burst of remote edits.
      frame = requestAnimationFrame(() => {
        frame = null;
        const touch = touched;
        touched = false;
        publish(touch);
      });
    };
    publish(false);
    frag.observeDeep(handler);
    return () => {
      frag.unobserveDeep(handler);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [ydoc, onContent]);


  return (
    <RichSurface editor={editor} canEdit={canEdit} isLight={isLight} docId={docId} toast={toast}
      stats={stats} uploadRef={uploadRef}>
      {children}
    </RichSurface>
  );
};

interface RichSurfaceProps extends Pick<Props, "canEdit" | "isLight" | "children" | "docId" | "toast"> {
  editor: Editor | null;
  stats: { words: number; chars: number };
  uploadRef: React.RefObject<(files: File[]) => void>;
  surface?: React.ReactNode;
  uploadAvailable?: boolean;
  history?: { undo: boolean; redo: boolean; run(redo: boolean): void };
}

export function RichSurface({ editor, canEdit, isLight, docId, toast, children, stats, uploadRef, surface,
  uploadAvailable = true, history }: RichSurfaceProps) {
  const { transfers, startTransfer } = useFileTransfers();
  const fileInput = useRef<HTMLInputElement>(null);
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            underline: e.isActive("underline"),
            strike: e.isActive("strike"),
            code: e.isActive("code"),
            codeBlock: e.isActive("codeBlock"),
            fontSize: normalizeFontSize(e.getAttributes("fontSize").size),
            defaultFontSize: RICH_FONT_SIZE * (e.isActive("heading", { level: 1 }) ? 1.95 : e.isActive("heading", { level: 2 }) ? 1.5 : e.isActive("heading", { level: 3 }) ? 1.2 : 1),
            h1: e.isActive("heading", { level: 1 }),
            h2: e.isActive("heading", { level: 2 }),
            bullet: e.isActive("bulletList"),
            ordered: e.isActive("orderedList"),
            task: e.isActive("taskList"),
            quote: e.isActive("blockquote"),
            left: e.isActive({ textAlign: "left" }),
            center: e.isActive({ textAlign: "center" }),
            right: e.isActive({ textAlign: "right" }),
          }
        : null,
  });

  const run = (fn: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => {
    if (!editor || !canEdit) return;
    fn(editor.chain().focus()).run();
  };
  const off = !canEdit;
  const icon = "h-4 w-4";

  /** Upload each file to the server, then drop it into the text as an image / player / download card. */
  const insertFiles = useCallback(
    async (files: File[]) => {
      if (!editor || !canEdit || !files.length) return;
      if (!uploadAvailable) { toast("Connect before adding files."); return; }
      for (const [index, file] of files.entries()) {
        const transfer = startTransfer(`${file.name}${files.length > 1 ? ` (${index + 1}/${files.length})` : ""}`);
        try {
          const ref = await uploadMedia(docId, file, transfer.upload);
          if (editor.isDestroyed || !editor.isEditable) return;
          const kind = kindOf(file.type || ref.mime, file.name);
          const src = `/api/media/${ref.id}`;
          const type = kind === "image" || kind === "video" || kind === "audio" ? kind : "attachment";
          editor
            .chain()
            .focus()
            .insertContent([{ type, attrs: { src, name: file.name, size: file.size, alt: file.name } }, { type: "paragraph" }])
            .run();
        } catch (e) {
          toast(e instanceof Error ? e.message : "Could not add the file");
        } finally {
          transfer.finish();
        }
      }
    },
    [editor, canEdit, docId, toast, startTransfer, uploadAvailable]
  );
  useEffect(() => {
    uploadRef.current = insertFiles;
  }, [insertFiles, uploadRef]);

  const pick = (accept: string) => {
    if (!fileInput.current || off) return;
    fileInput.current.accept = accept;
    fileInput.current.click();
  };

  return (
    <>
      {/* Formatting toolbar */}
      <div
        role="toolbar"
        aria-label="Formatting"
        onWheel={(e) => {
          if (e.deltaY !== 0) {
            e.currentTarget.scrollLeft += e.deltaY;
          }
        }}
        className={`h-[44px] border-b px-3 xl:px-5 flex items-center gap-1 overflow-x-auto min-w-0 toolbar-scroll shrink-0 select-none ${
          isLight ? "border-[rgba(0,0,0,0.06)] bg-[#F4F1EA]" : "border-[rgba(241,235,221,0.06)] bg-[#141513]"
        }`}
      >
        <Btn isLight={isLight} title="Undo (Ctrl+Z)" disabled={off || history?.undo === false}
          onClick={() => history ? history.run(false) : run((c) => c.undo())}>
          <Undo2 className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Redo (Ctrl+Y)" disabled={off || history?.redo === false}
          onClick={() => history ? history.run(true) : run((c) => c.redo())}>
          <Redo2 className={icon} />
        </Btn>
        <Divider isLight={isLight} />
        <FontSizeControl value={s?.fontSize ?? null} defaultValue={s?.defaultFontSize ?? RICH_FONT_SIZE}
          disabled={off || !editor || s?.code || s?.codeBlock} isLight={isLight}
          onChange={(size) => run((chain) => size === null ? chain.unsetFontSize() : chain.setFontSize(size))} />
        <Divider isLight={isLight} />
        <Btn isLight={isLight} title="Heading 1" active={s?.h1} disabled={off} onClick={() => run((c) => c.toggleHeading({ level: 1 }))}>
          <Heading1 className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Heading 2" active={s?.h2} disabled={off} onClick={() => run((c) => c.toggleHeading({ level: 2 }))}>
          <Heading2 className={icon} />
        </Btn>
        <Divider isLight={isLight} />
        <Btn isLight={isLight} title="Bold (Ctrl+B)" active={s?.bold} disabled={off} onClick={() => run((c) => c.toggleBold())}>
          <Bold className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Italic (Ctrl+I)" active={s?.italic} disabled={off} onClick={() => run((c) => c.toggleItalic())}>
          <Italic className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Underline (Ctrl+U)" active={s?.underline} disabled={off} onClick={() => run((c) => c.toggleUnderline())}>
          <Underline className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Strikethrough" active={s?.strike} disabled={off} onClick={() => run((c) => c.toggleStrike())}>
          <Strikethrough className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Inline code" active={s?.code} disabled={off} onClick={() => run((c) => c.toggleCode())}>
          <Code className={icon} />
        </Btn>
        <Divider isLight={isLight} />
        <Btn isLight={isLight} title="Bullet list" active={s?.bullet} disabled={off} onClick={() => run((c) => c.toggleBulletList())}>
          <List className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Numbered list" active={s?.ordered} disabled={off} onClick={() => run((c) => c.toggleOrderedList())}>
          <ListOrdered className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Task list" active={s?.task} disabled={off} onClick={() => run((c) => c.toggleTaskList())}>
          <CheckSquare className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Block quote" active={s?.quote} disabled={off} onClick={() => run((c) => c.toggleBlockquote())}>
          <Quote className={icon} />
        </Btn>
        <Divider isLight={isLight} />
        <Btn isLight={isLight} title="Align left" active={s?.left} disabled={off} onClick={() => run((c) => c.setTextAlign("left"))}>
          <AlignLeft className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Align center" active={s?.center} disabled={off} onClick={() => run((c) => c.setTextAlign("center"))}>
          <AlignCenter className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Align right" active={s?.right} disabled={off} onClick={() => run((c) => c.setTextAlign("right"))}>
          <AlignRight className={icon} />
        </Btn>
        <Divider isLight={isLight} />
        <Btn isLight={isLight} title="Insert image" disabled={off || !uploadAvailable} onClick={() => pick("image/*")}>
          <ImageIcon className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Insert video" disabled={off || !uploadAvailable} onClick={() => pick("video/*")}>
          <Video className={icon} />
        </Btn>
        <Btn isLight={isLight} title="Attach any file (PDF, ZIP, Word…)" disabled={off || !uploadAvailable} onClick={() => pick("*/*")}>
          <Paperclip className={icon} />
        </Btn>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const list = Array.from(e.target.files ?? []);
            e.target.value = "";
            insertFiles(list);
          }}
        />

        <div className="ml-auto pl-4 hidden 2xl:flex items-center gap-2 text-[11px] text-[#98958A] shrink-0">
          <span>{stats.words} words</span>
          <span>•</span>
          <span>{stats.chars} characters</span>
        </div>
      </div>

      <FileTransferProgress transfers={transfers} isLight={isLight} />
      {/* Writing surface */}
      <div className={`flex-1 overflow-y-auto p-4 sm:p-6 lg:p-10 ${isLight ? "coh-light" : "coh-dark"}`}>
        <div className="max-w-[760px] w-full mx-auto select-text">
          {children}
          {surface ?? <EditorContent editor={editor} />}
        </div>
      </div>
    </>
  );
}
