export type DocCategory = "doc" | "note" | "code" | "slides" | "sheet";
export type DocRole = "owner" | "editor" | "viewer";

export interface DocumentItem {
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
