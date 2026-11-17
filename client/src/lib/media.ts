import { API_URL } from "./config";
import { ApiError, NetworkError } from "./api";

/** Must match the server's default (MAX_MEDIA_MB). Bigger files are refused before uploading. */
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;
export const MEDIA_PREFIX = "/api/media/";

export interface MediaRef {
  id: string;
  name: string;
  mime: string;
  size: number;
}
export type MediaKind = "image" | "video" | "audio" | "pdf" | "other";

const EXT: Record<string, MediaKind> = {
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", avif: "image", bmp: "image", ico: "image", svg: "image",
  mp4: "video", webm: "video", mov: "video", m4v: "video", ogv: "video",
  mp3: "audio", wav: "audio", ogg: "audio", m4a: "audio", aac: "audio", flac: "audio", oga: "audio",
  pdf: "pdf",
};

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg",
  m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", pdf: "application/pdf",
};

/** Some browsers supply no MIME type. Use known extensions so previews can be served inline. */
export function fileMime(file: Pick<File, "type" | "name">): string {
  if (file.type && file.type !== "application/octet-stream") return file.type;
  return MIME_BY_EXT[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
}

/** What kind of thing is this file? Uses the MIME type, then falls back to the extension. */
export function kindOf(mime: string, name: string): MediaKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (mime === "application/pdf") return "pdf";
  return EXT[name.split(".").pop()?.toLowerCase() ?? ""] ?? "other";
}

export const mediaPath = (id: string) => `${MEDIA_PREFIX}${id}`;

/** Safe URL schemes for user-provided src attributes (images, video, audio, links). */
const SAFE_PROTOCOLS = ["http:", "https:", "mailto:"];
const SAFE_IMAGE_DATA_URL = /^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml);base64,/i;

/** Resolve a media/src URL. Only http:, https:, mailto: and safe image data: URLs
 * are allowed; unsafe protocols (javascript:, vbscript:, file:) become about:blank. */
export function resolveSrc(src: string): string {
  if (!src) return src;
  if (src.startsWith(MEDIA_PREFIX)) return `${API_URL}${src}`;
  try {
    const u = new URL(src);
    if (SAFE_PROTOCOLS.includes(u.protocol)) return src;
    if (u.protocol === "data:" && SAFE_IMAGE_DATA_URL.test(src)) return src;
    return "about:blank";
  } catch {
    return src;
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export async function uploadMedia(docId: string, file: File): Promise<MediaRef> {
  if (file.size > MAX_MEDIA_BYTES) throw new Error(`“${file.name}” is larger than ${MAX_MEDIA_BYTES / 1024 / 1024} MB`);
  if (file.size === 0) throw new Error(`“${file.name}” is empty`);
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/docs/${encodeURIComponent(docId)}/media`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": fileMime(file),
        "X-File-Name": encodeURIComponent(file.name),
      },
      body: file,
    });
  } catch {
    throw new NetworkError("Uploading files needs a connection");
  }
  const data = (await res.json().catch(() => null)) as { media?: MediaRef & { url: string }; error?: string } | null;
  if (!res.ok || !data?.media) throw new ApiError(res.status, data?.error ?? "Upload failed");
  const { id, name, mime, size } = data.media;
  return { id, name, mime, size };
}

/** Download a stored file's bytes (used for ZIP / DOCX / PPTX export). */
export async function fetchMedia(src: string): Promise<Uint8Array> {
  const res = await fetch(resolveSrc(src), { credentials: "include" });
  if (!res.ok) throw new Error(`Could not download a file (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Upload many files, a few at a time. Returns one result per input, in order. */
export async function uploadMany<T extends { file: File }>(
  docId: string,
  items: T[],
  onEach?: (done: number) => void,
  limit = 4
): Promise<(MediaRef | Error)[]> {
  const out: (MediaRef | Error)[] = new Array(items.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = await uploadMedia(docId, items[i].file);
      } catch (e) {
        out[i] = e instanceof Error ? e : new Error("Upload failed");
      }
      onEach?.(++done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
