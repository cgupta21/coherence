/** Upload request regression: files with no browser MIME must still be previewable. */
import assert from "node:assert/strict";
import { uploadMedia } from "../src/lib/media";

const originalFetch = globalThis.fetch;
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
    console.log("media upload MIME and request headers: ALL PASSED");
  } finally {
    globalThis.fetch = originalFetch;
  }
}
main().catch((error) => { console.error(error); process.exit(1); });
