export const authorityAbi = 1;
export { Doc as authorityDoc } from "yjs";
export { admitAnchoredCommand, evictCommandReplay, openAnchoredPresence, seedAnchoredCheckpoint, validateAnchoredCheckpoint } from "./command-journal";
export { convertMigrationContent, readMigrationContent } from "../sc04e/migration-document";
