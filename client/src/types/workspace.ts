export type DocCategory = "doc" | "note" | "code" | "slides" | "sheet";
export type DocRole = "owner" | "editor" | "viewer";
export type DocumentFormat = "legacy-yjs" | "anchored-slices/1";

export interface DocumentEditingFormat {
  contentFormat?: DocumentFormat;
  experimentalAuthority?: boolean;
  experimentalMigration?: boolean;
  authorityPreviewApproval?: string;
  authorityProductionApproval?: string;
}

export interface DocumentItem extends DocumentEditingFormat {
  id: string;
  title: string;
  category: DocCategory;
  workspace: string;
  /** human readable, derived from updatedAt */
  lastEdited: string;
  updatedAt: number;
  content: string;
  wordCount: number;
  starred?: boolean;
  coverImage?: string;
  tags: string[];
  role: DocRole;
  ownerName: string;
  /** People granted access, excluding the owner; absent in older device caches. */
  collaboratorCount?: number;
  deletedAt?: number | null;
  /** created offline — the server will get it when the connection returns */
  pendingCreate?: boolean;
}

export interface WorkspaceFolder {
  id: string;
  name: string;
  color: string;
  count: number;
}
