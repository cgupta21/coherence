import type { Fence, Status } from "../../../test/prototypes/sc05b/command-client";
import type { Peer } from "@/lib/sync/useCollabDoc";

export type AnchoredState = {
  role?: "owner" | "editor" | "viewer";
  status: Status | "Already open";
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  connected: boolean;
  pending: number;
  nearCheckpointLimit?: boolean;
  recovery: boolean;
  downloadable: boolean;
  canDiscard: boolean;
  head?: Fence;
  peers: Peer[];
};
export const initialAnchoredState: AnchoredState = {
  status: "Connecting", canEdit: false, canUndo: false, canRedo: false, connected: false, pending: 0,
  recovery: false, downloadable: false, canDiscard: false, peers: [],
};
