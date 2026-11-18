import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { fragmentText } from "../src/richText";

// Windows kills subprocesses forcibly, so stdin requests exercise the real graceful handler.
const child = `
  import "./src/index.ts";
  import { shutdown } from "./src/shutdown.ts";
  for await (const bytes of Bun.stdin.stream()) {
    const command = new TextDecoder().decode(bytes).trim();
    if (command === "handoff") shutdown.request("handoff");
    if (command === "signal") process.emit("SIGTERM");
  }
`;
const until = async (fn: () => boolean | Promise<boolean>, ms = 10_000) => {
  const deadline = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > deadline) throw new Error("timed out waiting for server shutdown test");
    await Bun.sleep(20);
  }
};

test("real handover saves edits, retires without accepting work, and stops when Render sends SIGTERM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "coh-drain-"));
  const procs: Bun.Subprocess<"pipe", "pipe", "pipe">[] = [];
  const sockets: WebSocket[] = [];
  const docs: Y.Doc[] = [];
  const start = (port: number) => {
    const proc = Bun.spawn(["bun", "-e", child], {
      cwd: import.meta.dir + "/..",
      env: {
        ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: "", PG_SESSION_URL: "",
        PGLITE_DATA_DIR: join(dir, "data"), PORT: String(port), JWT_SECRET: "shutdown-test-secret",
        CLIENT_ORIGIN: "http://localhost:3000", RENDER_SERVICE_ID: "srv-drain-test", SINGLE_INSTANCE_LOCK: "on",
      },
      stdin: "pipe", stdout: "pipe", stderr: "pipe",
    });
    procs.push(proc);
    return proc;
  };
  const waitUp = async (port: number, proc: Bun.Subprocess<"pipe", "pipe", "pipe">) => until(async () => {
    if (proc.exitCode !== null) throw new Error(`server exited: ${await new Response(proc.stderr).text()}`);
    try { return (await fetch(`http://localhost:${port}/health`)).ok; } catch { return false; }
  });
  const api = async (port: number, path: string, token?: string, body?: unknown) => {
    const response = await fetch(`http://localhost:${port}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    expect(response.status).toBe(200);
    return response;
  };
  const connect = async (docId: string, token: string) => {
    const doc = new Y.Doc();
    docs.push(doc);
    const ws = new WebSocket(`ws://localhost:4741/ws?doc=${docId}`, { headers: { Authorization: `Bearer ${token}` } } as any);
    sockets.push(ws);
    ws.binaryType = "arraybuffer";
    let synced = false;
    let closeCode = 0;
    ws.onclose = (event) => { closeCode = event.code; };
    ws.onopen = () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeSyncStep1(encoder, doc);
      ws.send(encoding.toUint8Array(encoder));
    };
    ws.onmessage = (event) => {
      const decoder = decoding.createDecoder(new Uint8Array(event.data as ArrayBuffer));
      if (decoding.readVarUint(decoder) !== 0) return;
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, 0);
      const type = syncProtocol.readSyncMessage(decoder, reply, doc, ws);
      if (encoding.length(reply) > 1) ws.send(encoding.toUint8Array(reply));
      if (type === syncProtocol.messageYjsSyncStep2) synced = true;
    };
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === ws || ws.readyState !== WebSocket.OPEN) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeUpdate(encoder, update);
      ws.send(encoding.toUint8Array(encoder));
    });
    await until(() => synced);
    return { doc, closeCode: () => closeCode };
  };
  try {
    const old = start(4741);
    await waitUp(4741, old);
    const signup = await api(4741, "/api/auth/signup", undefined, { name: "Drain", email: "drain@test.dev", password: "password123" });
    const token = signup.headers.getSetCookie().find((cookie) => cookie.startsWith("coherence_token="))!.split(";")[0].slice("coherence_token=".length);
    const created = await (await api(4741, "/api/docs", token, { title: "Handover", category: "doc", workspace: "" })).json() as any;
    const id = created.doc.id;
    const writer = await connect(id, token);
    const observer = await connect(id, token);
    writer.doc.transact(() => {
      const paragraph = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      paragraph.insert(0, [text]);
      text.insert(0, "Persist this final handover edit");
      writer.doc.getXmlFragment("default").push([paragraph]);
    });
    // The observer proves the server accepted the edit without issuing a save acknowledgement.
    await until(() => fragmentText(observer.doc.getXmlFragment("default")).includes("Persist this final handover edit"));
    old.stdin.write("handoff\n");
    await until(async () => {
      try { return await (await fetch("http://localhost:4741/health")).text() === "retired"; } catch { return false; }
    });
    await until(() => writer.closeCode() !== 0 && observer.closeCode() !== 0);
    expect([writer.closeCode(), observer.closeCode()]).toEqual([1012, 1012]);
    expect(old.exitCode).toBeNull(); // It must not exit and cause the old deployment to restart.
    const rejected = await fetch("http://localhost:4741/api/docs", { headers: { Authorization: `Bearer ${token}` } });
    expect(rejected.status).toBe(503);
    expect(rejected.headers.get("Retry-After")).toBe("2");
    old.stdin.write("signal\n");
    await until(() => old.exitCode !== null);
    expect(await old.exited).toBe(0);
    expect(await new Response(old.stderr).text()).toBe("");

    const next = start(4742);
    await waitUp(4742, next);
    const saved = await (await api(4742, `/api/docs/${id}`, token)).json() as any;
    expect(saved.doc.content).toContain("Persist this final handover edit");
    next.stdin.write("signal\n");
    await until(() => next.exitCode !== null);
    expect(await next.exited).toBe(0);
    expect(await new Response(next.stderr).text()).toBe("");
  } finally {
    for (const ws of sockets) ws.close();
    for (const doc of docs) doc.destroy();
    for (const proc of procs) if (proc.exitCode === null) proc.kill();
    await Promise.all(procs.map((proc) => proc.exited));
    rmSync(dir, { recursive: true, force: true });
  }
}, 45_000);
