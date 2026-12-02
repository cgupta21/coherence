/** Bounded test-only process lifecycle. Streams are drained from spawn, never after a timeout. */
import { createServer } from "node:net";
type Child = ReturnType<typeof Bun.spawn>;
/** The signal also bounds reading a response body after its headers arrive. */
export function testFetch(input: string | URL | Request, init: RequestInit = {}) {
  return fetch(input, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
}
export async function assertPortAvailable(port: number) {
  for (const host of ["127.0.0.1", "::1"]) await new Promise<void>((resolve, reject) => {
    const server = createServer(); server.once("error", (error: NodeJS.ErrnoException) => error.code === "EADDRNOTAVAIL" ? resolve() : reject(new Error(`Test port ${host}:${port} unavailable: ${error.code}`)));
    server.listen({ host, port, exclusive: true }, () => server.close(error => error ? reject(error) : resolve()));
  });
}
const captures = new WeakMap<Child, { stdout: string; stderr: string; done: Promise<void> }>();
export function captureChild(child: Child) {
  const existing = captures.get(child); if (existing) return existing;
  const state = { stdout: "", stderr: "", done: Promise.resolve() };
  async function drain(stream: unknown, key: "stdout" | "stderr") {
    if (!stream || typeof stream === "number" || !(stream instanceof ReadableStream)) return;
    const decoder = new TextDecoder();
    for await (const bytes of stream) state[key] = (state[key] + decoder.decode(bytes, { stream: true })).slice(-128_000);
    state[key] += decoder.decode();
  }
  state.done = Promise.all([drain(child.stdout, "stdout"), drain(child.stderr, "stderr")]).then(() => {});
  captures.set(child, state); return state;
}
export async function waitForExit(child: Child, description: string, timeoutMs = 10_000) {
  const output = captureChild(child);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([child.exited, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${description}: process ${child.pid} did not exit within ${timeoutMs}ms`)), timeoutMs); })]);
    await output.done; return result;
  } finally { if (timer) clearTimeout(timer); }
}
export async function stopChild(child: Child | undefined) {
  if (!child) return;
  if (child.exitCode === null) child.kill();
  await waitForExit(child, "cleanup", 5000);
}
export async function waitForHealth(child: Child, port: number, timeoutMs = 15_000) {
  const output = captureChild(child), deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`startup on ${port}: process exited ${child.exitCode}; ${output.stderr.slice(-3000)}`);
    try {
      const response = await fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok && await response.text() === "ok" && output.stdout.includes(`Coherence server listening on http://localhost:${port}`)) return;
    } catch { /* listener not ready, or the individual probe deadline expired */ }
    await Bun.sleep(50);
  }
  throw new Error(`startup on ${port}: no healthy initialized backend within ${timeoutMs}ms; ${output.stderr.slice(-3000)}`);
}
