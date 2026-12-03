/** Shared transport limits. These are safety bounds, not a capacity guarantee. */
export const MAX_SYNC_FRAME_BYTES = 16 * 1024 * 1024;
export const MAX_SYNC_PAYLOAD_BYTES = MAX_SYNC_FRAME_BYTES - 16;
