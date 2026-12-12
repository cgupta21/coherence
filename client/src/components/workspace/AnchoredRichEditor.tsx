"use client";

import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { RichSurface } from "./RichEditor";
import { startAnchoredSession } from "@/lib/anchored/session";
import { initialAnchoredState, type AnchoredState } from "@/lib/anchored/state";
import { download } from "@/lib/export";
import { documentDatabaseName, ownedDraftDatabases, readOwnedLegacyDraft } from "@/lib/offlineDrafts";
import { accountStorageState } from "@/lib/offlineStore";
import { useAppDialog } from "@/components/common/AppDialog";

interface Props {
  docId: string;
  account: string;
  offline: boolean;
  isLight: boolean;
  children?: React.ReactNode;
  onState(value: AnchoredState): void;
  onEditor(editor: Editor | null): void;
  onContent(text: string, words: number): void;
  onMetadata(value: { title: string; tags: string[] }): void;
  onTyping(handler: (value: boolean) => void): void;
  toast(message: string): void;
}

export function AnchoredRichEditor(props: Props) {
  const { docId, account, offline, isLight, children, toast } = props;
  const callbacks = useRef(props);
  const root = useRef<HTMLDivElement>(null);
  const session = useRef<ReturnType<typeof startAnchoredSession>>(undefined);
  const uploadRef = useRef<(files: File[]) => void>(() => {});
  const [state, setState] = useState(initialAnchoredState);
  const [warning, setWarning] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  const [legacy, setLegacy] = useState(false);
  const { confirmDialog, dialog } = useAppDialog(isLight);

  useEffect(() => { callbacks.current = props; });
  useEffect(() => {
    const mounted = startAnchoredSession({
      root: root.current!, docId, account, offline: callbacks.current.offline,
      state(value) { setState(value); callbacks.current.onState(value); },
      message: setWarning,
      editor(value) { setEditor(value); callbacks.current.onEditor(value); },
      content(text, words) {
        setStats({ words, chars: text.replace(/\n/g, "").length });
        callbacks.current.onContent(text, words);
      },
      metadata: value => callbacks.current.onMetadata(value),
      upload: files => uploadRef.current(files),
    });
    session.current = mounted;
    callbacks.current.onTyping(mounted.setTyping);
    let active = true;
    void ownedDraftDatabases(account).then(names => {
      if (active) setLegacy(names.includes(documentDatabaseName(account, docId)));
    }).catch(() => {});
    return () => {
      active = false;
      session.current = undefined;
      mounted.stop();
    };
  }, [account, docId]);
  useEffect(() => { session.current?.setOffline(offline); }, [offline]);

  async function downloadLegacy() {
    const scope = accountStorageState(account);
    if (scope.startsWith("pending:")) return;
    try {
      const bytes = await readOwnedLegacyDraft(account, docId);
      if (!bytes || !session.current || accountStorageState(account) !== scope) return;
      download("coherence-legacy-draft.yjs", new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
    } catch {
      toast("Could not read this device’s legacy draft.");
    }
  }

  return <>
    {dialog}
    <RichSurface editor={editor} stats={stats} canEdit={state.canEdit} uploadAvailable={state.connected}
      isLight={isLight} docId={docId} toast={toast} uploadRef={uploadRef}
      history={{ undo: state.canUndo, redo: state.canRedo, run: redo => session.current?.history(redo) }}
      surface={<div ref={root} data-editor-format="anchored-slices/1" />}>
      {children}
      {(warning || state.nearCheckpointLimit || state.recovery || state.downloadable || legacy || !editor) && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-[12px]">
          {warning && <span role="alert">{warning}</span>}
          {!warning && state.nearCheckpointLimit && <span role="status">This document has used at least 90% of its 1 MiB checkpoint limit. Continue new work in a new document.</span>}
          {!warning && !state.recovery && state.pending > 0 && <span role="status">
            {state.pending} {state.pending === 1 ? "edit" : "edits"} saved on this device, awaiting confirmation.
          </span>}
          {!warning && state.recovery && <span role="status">This device has a draft to review.</span>}
          {!warning && !editor && !state.recovery && <span role="status">
            {state.status === "Already open" ? "This document is open in another tab." :
              state.status === "Access ended" ? "This session no longer has access to the document." :
                offline ? "Connect once to open this document on this device." : "Opening document…"}
          </span>}
          {state.downloadable && <button className="underline" type="button" onClick={() => {
            const value = session.current?.exportDraft();
            if (value) download("coherence-offline-draft.json", new Blob([JSON.stringify(value)], { type: "application/json" }));
          }}>Download draft</button>}
          {state.canDiscard && <button className="underline" type="button" onClick={async () => {
            if (await confirmDialog({ title: "Discard local recovery draft?", description: "Download the draft first if you want to keep these edits.",
              confirmLabel: "Discard draft", danger: true })) {
              try { session.current?.discardDraft(); }
              catch { toast("The local draft could not be removed."); }
            }
          }}>Discard recovery draft</button>}
          {legacy && <button type="button" className="underline" onClick={() => void downloadLegacy()}>Download legacy draft</button>}
        </div>
      )}
    </RichSurface>
  </>;
}
