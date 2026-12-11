import type { DocCategory, DocumentEditingFormat } from "@/types/workspace";

export function canUseAuthority(document: DocumentEditingFormat) {
  if (!document.experimentalAuthority) return false;
  if (process.env.NODE_ENV !== "production") return true;
  if (typeof window === "undefined") return false;
  const production = process.env.NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_APPROVAL;
  if (production) {
    return document.authorityProductionApproval === production &&
      window.location.origin === process.env.NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_ORIGIN;
  }
  const approval = process.env.NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_APPROVAL;
  return !!approval && document.authorityPreviewApproval === approval &&
    window.location.origin === process.env.NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_ORIGIN;
}

export function workspaceEditor(document: (DocumentEditingFormat & { category: DocCategory }) | null) {
  if (!document) return "unavailable";
  if (!document.contentFormat || document.contentFormat === "legacy-yjs") return "legacy";
  if (canUseAuthority(document) &&
      document.contentFormat === "anchored-slices/1" && (document.category === "doc" || document.category === "note")) {
    return "anchored";
  }
  return "unavailable";
}
