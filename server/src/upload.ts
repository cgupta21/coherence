/** Bounded body reading, file-signature checks and small concurrency helpers for uploads. */

export class BodyTooLargeError extends Error {
  constructor(public limit: number) {
    super(`body exceeds ${limit} bytes`);
  }
}

/**
 * Memory model for one upload (N = the file's size):
 *  - Known Content-Length: the body is read straight into one pre-allocated N-byte buffer, then the
 *    database driver makes at most one more copy while persisting -> peak ~ 2N.
 *  - Chunked / unknown length: the chunks (N) are held while they are combined into one buffer (N),
 *    and the driver may copy again (N) before the garbage collector frees the chunks -> peak ~ 3N.
 * Reservations use these factors so the in-flight budget is an upper bound on buffered memory.
 */
export const KNOWN_LENGTH_FACTOR = 2;
export const CHUNKED_FACTOR = 3;

/** Bytes to reserve for an upload, given the declared Content-Length (or NaN/undefined if absent) and the per-file limit. */
export function reservationBytes(declared: number | undefined, maxFile: number): number {
  const known = typeof declared === "number" && Number.isFinite(declared) && declared > 0 && declared <= maxFile;
  return known ? declared * KNOWN_LENGTH_FACTOR : maxFile * CHUNKED_FACTOR;
}

/**
 * Read a request body into memory, never holding more than `max` bytes.
 * Content-Length is only used to refuse early and to pre-allocate; the byte count while streaming is
 * what is enforced, so a missing, understated or chunked length cannot get past the limit. The stream
 * is cancelled as soon as the limit (or the declared length) is crossed.
 */
export async function readBodyBytes(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw new BodyTooLargeError(max);
  if (!req.body) return new Uint8Array(0);

  const reader = req.body.getReader();
  const prealloc = Number.isFinite(declared) && declared > 0 ? new Uint8Array(declared) : null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max || (prealloc && total > prealloc.byteLength)) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError(max);
      }
      if (prealloc) prealloc.set(value, total - value.byteLength);
      else chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
  if (prealloc) return total === prealloc.byteLength ? prealloc : prealloc.subarray(0, total);
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));

/**
 * Check that the bytes look like the type the client declared, for the types browsers show inline
 * (where a mislabelled file would be dangerous). Returns false on a mismatch. Types we cannot
 * check reliably (video/audio containers, plain text, arbitrary downloads) are not judged.
 */
export function matchesDeclaredType(mime: string, b: Uint8Array): boolean {
  switch (mime.toLowerCase()) {
    case "image/png":
      return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
    case "image/jpg":
      return startsWith(b, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a";
    case "image/webp":
      return ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP";
    case "image/bmp":
      return ascii(b, 0, 2) === "BM";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return startsWith(b, [0, 0, 1, 0]);
    case "image/avif":
      return ascii(b, 4, 8) === "ftyp" && /^(avif|avis)/.test(ascii(b, 8, 12));
    case "application/pdf":
      return ascii(b, 0, 1024).includes("%PDF-");
    case "image/svg+xml": {
      const head = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 4096)).replace(/^\uFEFF/, "");
      return /<svg[\s>/]/i.test(head);
    }
    default:
      return true;
  }
}

/** Bounds the total bytes being buffered by in-flight uploads, so many parallel uploads cannot exhaust memory. */
export class ByteBudget {
  private used = 0;
  constructor(public readonly capacity: number) {}
  tryReserve(n: number): (() => void) | null {
    if (this.used + n > this.capacity) return null;
    this.used += n;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.used -= n;
      }
    };
  }
  get inUse() {
    return this.used;
  }
}
