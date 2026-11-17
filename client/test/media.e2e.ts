/** Upload request regression: files with no browser MIME must still be previewable. */
import assert from "node:assert/strict";
import { uploadMedia, uploadMany, type MediaProgress } from "../src/lib/media";

class TestRequest {
  static instances: TestRequest[] = [];
  upload: { onprogress?: (event: { loaded: number; total: number; lengthComputable: boolean }) => void; onload?: () => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  withCredentials = false;
  status = 200;
  responseText = JSON.stringify({ media: { id: "xhr", name: "photo.png", mime: "image/png", size: 100 } });
  method = "";
  url = "";
  headers = new Headers();
  body?: File;
  constructor() { TestRequest.instances.push(this); }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers.set(name, value); }
  send(body: File) { this.body = body; }
}

const originalFetch = globalThis.fetch;
const originalXHR = globalThis.XMLHttpRequest;
async function main() {
  try {
    for (const [name, type, expected] of [
      ["PHOTO.PNG", "", "image/png"],
      ["clip.mp4", "application/octet-stream", "video/mp4"],
      ["report.pdf", "", "application/pdf"],
      ["unknown.bin", "", "application/octet-stream"],
      ["photo.png", "image/webp", "image/webp"],
    ]) {
      const file = new File([new Uint8Array([1, 2, 3])], name, { type });
      globalThis.fetch = async (url, init) => {
        assert.match(String(url), /\/api\/docs\/doc%20id\/media$/);
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("Content-Type"), expected);
        assert.equal(headers.get("X-File-Name"), encodeURIComponent(name));
        assert.equal(init?.credentials, "include");
        assert.equal(init?.body, file);
        return Response.json({ media: { id: "m1", name, mime: expected, size: file.size } });
      };
      assert.equal((await uploadMedia("doc id", file)).mime, expected);
    }
    globalThis.XMLHttpRequest = TestRequest as unknown as typeof XMLHttpRequest;
    const file = new File([new Uint8Array(100)], "photo.png", { type: "image/png" });
    const events: MediaProgress[] = [];
    let finished = false;
    const pending = uploadMedia("doc id", file, (p) => events.push(p)).then((ref) => { finished = true; return ref; });
    const xhr = TestRequest.instances.at(-1)!;
    assert.equal(xhr.withCredentials, true);
    assert.equal(xhr.headers.get("X-File-Name"), "photo.png");
    assert.equal(xhr.headers.get("Content-Type"), "image/png");
    assert.equal(xhr.body, file);
    xhr.upload.onprogress?.({ loaded: 25, total: 100, lengthComputable: true });
    assert.deepEqual(events.at(-1), { loaded: 25, total: 100, phase: "uploading" });
    xhr.upload.onload?.();
    await Promise.resolve();
    assert.equal(finished, false, "sending all bytes does not mean the server saved the media");
    assert.equal(events.at(-1)?.phase, "processing");
    xhr.onload?.();
    assert.equal((await pending).id, "xhr");
    assert.equal(events.at(-1)?.phase, "complete");
    for (const outcome of ["rejected", "network", "cancelled"]) {
      const failed = uploadMedia("doc", file, () => {});
      const request = TestRequest.instances.at(-1)!;
      if (outcome === "rejected") { request.status = 413; request.responseText = JSON.stringify({ error: "Too large" }); request.onload?.(); }
      if (outcome === "network") request.onerror?.();
      if (outcome === "cancelled") request.onabort?.();
      await assert.rejects(failed, /Too large|connection|cancelled/);
    }
    const before = TestRequest.instances.length;
    const batchEvents: MediaProgress[] = [];
    const batch = uploadMany("doc", [{ file }, { file: new File([new Uint8Array(200)], "clip.webm") }], undefined, 2, (p) => batchEvents.push(p));
    const [first, second] = TestRequest.instances.slice(before);
    first.upload.onprogress?.({ loaded: 30, total: 100, lengthComputable: true });
    second.upload.onprogress?.({ loaded: 50, total: 200, lengthComputable: true });
    assert.deepEqual(batchEvents.at(-1), { loaded: 80, total: 300, phase: "uploading" });
    first.onload?.(); second.onload?.();
    assert.equal((await batch).length, 2);
    assert.deepEqual(batchEvents.at(-1), { loaded: 300, total: 300, phase: "complete" });
    console.log("media upload MIME and request headers: ALL PASSED");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.XMLHttpRequest = originalXHR;
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
