/**
 * Validated size limits.
 *
 * `Number(process.env.X ?? default)` is dangerous: "abc" becomes NaN (every `size > NaN` check is
 * false, so the limit silently stops working), "0" or "-5" make every request fail or pass
 * unpredictably, and "" becomes 0. These helpers fail fast at startup instead.
 */
import { CHUNKED_FACTOR } from "./upload";

export class ConfigError extends Error {}

const MB = 1024 * 1024;

/** Read a size in MB from the environment. Unset/empty -> default. Anything else must be a finite number within bounds. */
export function parseLimitMb(
  name: string,
  raw: string | undefined,
  defaultMb: number,
  { minMb, maxMb }: { minMb: number; maxMb: number }
): number {
  const text = (raw ?? "").trim();
  if (text === "") return Math.floor(defaultMb * MB);
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new ConfigError(`${name}="${raw}" is not a valid size. Use a positive number of megabytes, e.g. ${defaultMb}.`);
  }
  const mb = Number(text);
  if (!Number.isFinite(mb) || mb < minMb || mb > maxMb) {
    throw new ConfigError(`${name}=${text} is out of range (allowed: ${minMb} to ${maxMb} MB).`);
  }
  return Math.floor(mb * MB);
}

export interface UploadLimits {
  /** largest single file, bytes */
  media: number;
  /** total file storage per document, bytes */
  doc: number;
  /** bytes of upload memory that may be reserved at the same moment */
  inflight: number;
  /** largest JSON request body, bytes */
  json: number;
}

export function resolveUploadLimits(env: Record<string, string | undefined>): UploadLimits {
  const limits: UploadLimits = {
    media: parseLimitMb("MAX_MEDIA_MB", env.MAX_MEDIA_MB, 25, { minMb: 0.01, maxMb: 1024 }),
    doc: parseLimitMb("MAX_DOC_MEDIA_MB", env.MAX_DOC_MEDIA_MB, 250, { minMb: 0.01, maxMb: 102_400 }),
    inflight: parseLimitMb("MAX_INFLIGHT_UPLOAD_MB", env.MAX_INFLIGHT_UPLOAD_MB, 200, { minMb: 1, maxMb: 16_384 }),
    json: parseLimitMb("MAX_JSON_BODY_MB", env.MAX_JSON_BODY_MB, 1, { minMb: 0.01, maxMb: 64 }),
  };
  if (limits.doc < limits.media) {
    throw new ConfigError("MAX_DOC_MEDIA_MB must be at least MAX_MEDIA_MB (a document must be able to hold one maximum-size file).");
  }
  // The worst case reservation for one upload is CHUNKED_FACTOR x the file limit. If the budget is
  // smaller than that, a maximum-size upload could never be admitted even on an idle server.
  const needMb = Math.ceil((CHUNKED_FACTOR * limits.media) / MB);
  if (limits.inflight < CHUNKED_FACTOR * limits.media) {
    throw new ConfigError(
      `MAX_INFLIGHT_UPLOAD_MB must be at least ${CHUNKED_FACTOR} x MAX_MEDIA_MB (>= ${needMb} MB for the current MAX_MEDIA_MB), ` +
        "otherwise a maximum-size upload could never be accepted."
    );
  }
  return limits;
}
