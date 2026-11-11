import { describe, expect, test } from "bun:test";
import { ConfigError, parseLimitMb, resolveUploadLimits } from "../src/limits";
import { CHUNKED_FACTOR, KNOWN_LENGTH_FACTOR, readBodyBytes, reservationBytes } from "../src/upload";

const MB = 1024 * 1024;
const opts = { minMb: 0.01, maxMb: 1024 };

describe("size limit parsing (a bad value must never silently disable a limit)", () => {
  test("unset and empty values use the default", () => {
    expect(parseLimitMb("X", undefined, 25, opts)).toBe(25 * MB);
    expect(parseLimitMb("X", "", 25, opts)).toBe(25 * MB);
    expect(parseLimitMb("X", "   ", 25, opts)).toBe(25 * MB);
  });

  test("valid numbers (integers and decimals) are accepted", () => {
    expect(parseLimitMb("X", "1", 25, opts)).toBe(MB);
    expect(parseLimitMb("X", " 2.5 ", 25, opts)).toBe(Math.floor(2.5 * MB));
  });

  test("zero, negative, NaN, Infinity, hex, exponent and text are refused with the variable's name", () => {
    for (const bad of ["0", "-1", "-0.5", "NaN", "Infinity", "-Infinity", "abc", "1e3", "0x10", "1,5", "5MB", "1 2", "++1"]) {
      expect(() => parseLimitMb("MAX_MEDIA_MB", bad, 25, opts)).toThrow(ConfigError);
      expect(() => parseLimitMb("MAX_MEDIA_MB", bad, 25, opts)).toThrow(/MAX_MEDIA_MB/);
    }
  });

  test("out-of-range values are refused (too small and absurdly large)", () => {
    expect(() => parseLimitMb("X", "0.001", 25, opts)).toThrow(/out of range/);
    expect(() => parseLimitMb("X", "99999999", 25, opts)).toThrow(/out of range/);
  });
});

describe("upload limit set", () => {
  test("defaults are consistent", () => {
    const l = resolveUploadLimits({});
    expect(l).toEqual({ media: 25 * MB, doc: 250 * MB, inflight: 200 * MB, json: 1 * MB });
    expect(l.inflight).toBeGreaterThanOrEqual(CHUNKED_FACTOR * l.media);
  });

  test("the in-flight budget must be able to admit one maximum-size upload", () => {
    expect(() => resolveUploadLimits({ MAX_MEDIA_MB: "100", MAX_INFLIGHT_UPLOAD_MB: "200" })).toThrow(/MAX_INFLIGHT_UPLOAD_MB must be at least 3 x MAX_MEDIA_MB/);
    expect(() => resolveUploadLimits({ MAX_MEDIA_MB: "1", MAX_INFLIGHT_UPLOAD_MB: "2" })).toThrow(/MAX_INFLIGHT_UPLOAD_MB/);
    expect(resolveUploadLimits({ MAX_MEDIA_MB: "1", MAX_INFLIGHT_UPLOAD_MB: "3" }).inflight).toBe(3 * MB);
  });

  test("a document must be able to hold one maximum-size file", () => {
    expect(() => resolveUploadLimits({ MAX_MEDIA_MB: "30", MAX_DOC_MEDIA_MB: "10", MAX_INFLIGHT_UPLOAD_MB: "200" })).toThrow(/MAX_DOC_MEDIA_MB/);
  });

  test("each limit variable is validated, including the JSON body limit", () => {
    for (const name of ["MAX_MEDIA_MB", "MAX_DOC_MEDIA_MB", "MAX_INFLIGHT_UPLOAD_MB", "MAX_JSON_BODY_MB"]) {
      for (const bad of ["abc", "0", "-3", "NaN"]) {
        expect(() => resolveUploadLimits({ [name]: bad })).toThrow(new RegExp(name));
      }
    }
  });
});

describe("memory reservation model", () => {
  const max = 10 * MB;
  test("known length reserves buffer + one driver copy; unknown/chunked reserves the worst case", () => {
    expect(reservationBytes(4 * MB, max)).toBe(4 * MB * KNOWN_LENGTH_FACTOR);
    expect(reservationBytes(undefined, max)).toBe(max * CHUNKED_FACTOR);
    expect(reservationBytes(NaN, max)).toBe(max * CHUNKED_FACTOR);
    expect(reservationBytes(0, max)).toBe(max * CHUNKED_FACTOR);
    expect(reservationBytes(-5, max)).toBe(max * CHUNKED_FACTOR);
  });
  test("a length above the file limit never gets a small reservation", () => {
    expect(reservationBytes(max + 1, max)).toBe(max * CHUNKED_FACTOR);
  });
  test("the reservation is never smaller than what the reader can hold (known length: >= 2N, chunked: >= 3N)", () => {
    for (const n of [1, 1000, MB, 9 * MB]) expect(reservationBytes(n, max)).toBeGreaterThanOrEqual(2 * n);
    expect(reservationBytes(undefined, max)).toBeGreaterThanOrEqual(3 * max);
  });
});

describe("readBodyBytes pre-allocation", () => {
  const streamOf = (chunks: Uint8Array[]) =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        const n = chunks.shift();
        n ? c.enqueue(n) : c.close();
      },
    });
  const req = (body: any, headers: Record<string, string>) => new Request("http://x/", { method: "POST", body, headers, duplex: "half" } as any);

  test("known length: data is assembled in one buffer, byte-for-byte", async () => {
    const out = await readBodyBytes(req(streamOf([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]), { "content-length": "5" }), 100);
    expect([...out]).toEqual([1, 2, 3, 4, 5]);
  });
  test("a body longer than its declared length is refused", async () => {
    await expect(readBodyBytes(req(streamOf([new Uint8Array(6)]), { "content-length": "5" }), 100)).rejects.toThrow();
  });
  test("a shorter-than-declared body returns only the bytes received", async () => {
    const out = await readBodyBytes(req(streamOf([new Uint8Array([9, 9])]), { "content-length": "5" }), 100);
    expect([...out]).toEqual([9, 9]);
  });
});

describe("startup refuses invalid limit configuration", () => {
  const start = async (env: Record<string, string>) => {
    const proc = Bun.spawn(["bun", "src/index.ts"], {
      cwd: import.meta.dir + "/..",
      env: { ...process.env, NODE_ENV: "test", DATABASE_URL: "", PGLITE_DATA_DIR: "memory://", PORT: "4611", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const timer = setTimeout(() => proc.kill(), 20_000);
    const code = await Promise.race([proc.exited, Bun.sleep(6000).then(() => "running" as const)]);
    clearTimeout(timer);
    const err = await new Response(proc.stderr).text().catch(() => "");
    if (code === "running") proc.kill();
    return { code, err };
  };
  test("MAX_MEDIA_MB=abc stops the server with a clear message", async () => {
    const r = await start({ MAX_MEDIA_MB: "abc" });
    expect(r.code).not.toBe("running");
    expect(r.code).not.toBe(0);
    expect(r.err).toMatch(/MAX_MEDIA_MB/);
  }, 30_000);
  test("MAX_INFLIGHT_UPLOAD_MB=0 stops the server", async () => {
    const r = await start({ MAX_INFLIGHT_UPLOAD_MB: "0" });
    expect(r.code).not.toBe("running");
    expect(r.err).toMatch(/MAX_INFLIGHT_UPLOAD_MB/);
  }, 30_000);
});
