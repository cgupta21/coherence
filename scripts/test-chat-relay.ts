import assert from "node:assert/strict";
import type { ChatEvent } from "../server/src/temporaryChat";

/** Authenticated SSE client for the real-server integration tests. */
export async function openChatRelay(base: string, docId: string, token: string, tab: string) {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 10_000);
  try {
    const response = await fetch(`${base}/api/docs/${docId}/chat/events`, {
      headers: { Authorization: `Bearer ${token}`, "X-Coherence-Chat-Session": tab },
      signal: abort.signal,
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const events: ChatEvent[] = [];
    let buffer = "";
    let connected = false;
    const ingest = (value: Uint8Array) => {
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (line === ": connected") connected = true;
        else if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)) as ChatEvent);
      }
    };
    while (!connected) {
      const next = await reader.read();
      assert.ok(!next.done, "Chat relay closed before readiness");
      ingest(next.value);
    }
    clearTimeout(deadline);
    let closed = false;
    const draining = (async () => {
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          ingest(next.value);
        }
      } catch (error) {
        if (!abort.signal.aborted) throw error;
      } finally { closed = true; }
    })();
    // Observe errors immediately; close() also awaits the original promise.
    void draining.catch(() => {});
    return { events, get closed() { return closed; }, async close() { abort.abort(); await draining; } };
  } catch (error) {
    abort.abort();
    throw error;
  } finally { clearTimeout(deadline); }
}
