import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { consumeCommandWsTicket, consumeWsTicket, createCommandWsTicket } from "../src/ticket";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { captureChild, stopChild, testFetch, waitForExit, waitForHealth } from "./process-helper";

type Fence = { format: string; generation: string; revision: number; digest: string };
type Frame = Fence & { type: string; id?: string; participant?: string; duplicate?: boolean;
  seq: number; admissionMs?: number; replayMs?: number; receipt?: Fence & { id: string }; value?: unknown; update?: string };
type Stamp = Frame & { seen: number };
type Step = { stepType: string; [key: string]: unknown };
const fence = ({ format, generation, revision, digest }: Fence): Fence => ({ format, generation, revision, digest });
const insertion = (from: number, text: string): Step => ({ stepType: "replace", from, to: from, slice: { content: [{ type: "text", text }] } });
const PORT = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    server.close(error => error || !address || typeof address === "string" ? reject(error ?? new Error("No port")) : resolve(address.port));
  });
});

async function resources(pid: number) {
  if (process.platform !== "win32") return null;
  const processProbe = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
    "$p=Get-Process -Id " + pid + "; Write-Output ($p.WorkingSet64.ToString() + ',' + $p.CPU.ToString([Globalization.CultureInfo]::InvariantCulture))"],
  { stdout: "pipe", stderr: "ignore" });
  const output = await new Response(processProbe.stdout).text();
  if (await processProbe.exited !== 0 || !/^\d+,[\d.]+\s*$/.test(output)) return null;
  const [bytes, cpuSeconds] = output.trim().split(",").map(Number);
  return { rssMiB: +(bytes / 1024 ** 2).toFixed(1), cpuSeconds };
}

async function json<T>(r: Response, status = 200): Promise<T> {
  const body = await r.text();
  if (r.status !== status) throw new Error("Expected " + status + ", got " + r.status + " " + body);
  return JSON.parse(body);
}

class Client {
  readonly frames: Stamp[] = [];
  readonly closed: Promise<number>;
  private wake = new Set<() => void>();
  private ended?: number;
  constructor(readonly ws: WebSocket, readonly cookie: string) {
    this.closed = new Promise(resolve => ws.addEventListener("close", event => {
      this.ended = event.code;
      resolve(event.code);
      for (const wake of this.wake) wake();
    }, { once: true }));
    ws.addEventListener("message", event => {
      this.frames.push({ ...JSON.parse(String(event.data)), seen: performance.now() });
      for (const wake of this.wake) wake();
    });
  }
  send(value: object) { this.ws.send(JSON.stringify(value)); }
  find(predicate: (frame: Stamp) => boolean): Promise<Stamp> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.wake.delete(check);
        reject(new Error("No matching frame. Last frames: " + JSON.stringify(this.frames.slice(-5).map(({ type, revision, id, receipt }) =>
          ({ type, revision, id, receipt })))));
      }, 8000);
      const check = () => {
        const found = this.frames.find(predicate);
        if (!found && this.ended === undefined) return;
        clearTimeout(timer);
        this.wake.delete(check);
        if (found) resolve(found);
        else reject(new Error("Command socket closed: " + this.ended));
      };
      this.wake.add(check);
      check();
    });
  }
}

async function realtimeMatrix(native?: string) {
  if (native) {
    const url = new URL(native);
    if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || !/^\/coherence_sc05b_[a-z0-9_]+$/.test(url.pathname)) {
      throw new Error("Expected a disposable loopback SC-05B PostgreSQL database");
    }
  }
  const data = mkdtempSync(join(tmpdir(), "coherence-sc05a-realtime-"));
  const cwd = resolve(import.meta.dir, "..");
  const port = await PORT();
  const origin = "http://localhost:" + port;
  const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: "", TEST_DATABASE_URL: native ?? "", PGLITE_DATA_DIR: data,
    CLIENT_ORIGIN: origin, JWT_SECRET: randomBytes(32).toString("hex"), SINGLE_INSTANCE_LOCK: "off",
    COHERENCE_EXPERIMENTAL_AUTHORITY: "1", PORT: String(port), WS_REVALIDATE_MS: "500" };
  let server: ReturnType<typeof Bun.spawn> | undefined;
  const opened = new Set<Client>();
  const request = (path: string, cookie?: string, body?: object, method = body ? "POST" : "GET") => testFetch(origin + path, {
    method, headers: { Origin: origin, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  async function socket(path: string, cookie: string) {
    const result = await json<{ ticket: string }>(await request(path + "/authority/ticket", cookie, {}));
    const endpoint = new URL("/ws/authority", origin.replace("http:", "ws:"));
    endpoint.searchParams.set("doc", path.split("/").at(-1)!);
    endpoint.searchParams.set("ticket", result.ticket);
    const ws = new WebSocket(endpoint, { headers: { Origin: origin } });
    const peer = new Client(ws, cookie);
    opened.add(peer);
    await peer.find(frame => frame.type === "checkpoint");
    return peer;
  }
  async function register(path: string, peer: Client, against: Fence, name: string) {
    return (await json<{ writerId: string }>(await request(path + "/authority/writers", peer.cookie, { base: fence(against), clientId: name }))).writerId;
  }
  function send(peer: Client, writerId: string, id: string, base: Fence, command: object) {
    const request = { writerId, id, base: fence(base), command };
    peer.send({ type: "command", request });
    return request;
  }
  const intent = (...steps: Step[]) => ({ kind: "intent", steps });
  const receipt = (p: Client, id: string) => p.find(f => f.type === "rejected" && f.id === id ||
    f.type === "receipt" && f.receipt?.id === id).then(frame => {
    if (frame.type === "rejected") throw new Error(JSON.stringify(frame));
    return frame;
  });

  try {
    const setup = Bun.spawn([process.execPath, "test/command-fixture.ts", "realtime"], { cwd, env, stdout: "pipe", stderr: "pipe" });
    const log = captureChild(setup);
    if (await waitForExit(setup, "SC-05B fixture") !== 0) throw new Error(log.stderr);
    server = Bun.spawn([process.execPath, "src/index.ts"], { cwd, env, stdout: "pipe", stderr: "pipe" });
    await waitForHealth(server, port);
    const baseline = await resources(server.pid);
    const cookies: string[] = [];
    for (let i = 0; i < 10; i++) {
      const login = await request("/api/auth/login", undefined, { email: "matrix-user-" + i + "@example.test", password: "synthetic-phase05-pass" });
      await json(login);
      cookies.push(login.headers.get("set-cookie")!.split(";")[0]);
    }
    for (const category of ["doc", "note"]) for (const count of [2, 5, 10]) {
      const path = "/api/docs/sc05b-" + category + "-" + count;
      const peers = await Promise.all(cookies.slice(0, count).map(cookie => socket(path, cookie)));
      const initial = fence(await peers[0].find(frame => frame.type === "checkpoint"));
      const writers = await Promise.all(peers.map((peer, i) => register(path, peer, initial, "tab-" + i)));
      const checkpoint = () => request(path + "/authority", cookies[0]).then(response => json<Fence>(response));
      const summary = () => request(path, cookies[0]).then(async response => (await json<{ doc: { content: string } }>(response)).doc.content);
      async function complete(base: Fence, edits: { actor: number; id: string; command: object }[]) {
        const emit = performance.now();
        for (const edit of edits) send(peers[edit.actor], writers[edit.actor], edit.id, base, edit.command);
        const acks = await Promise.all(edits.map(edit => receipt(peers[edit.actor], edit.id)));
        const live = await checkpoint();
        expect(live.revision).toBe(base.revision + edits.length);
        const final = await Promise.all(peers.map(peer => peer.find(frame => (frame.type === "revision" || frame.type === "checkpoint") &&
          frame.generation === live.generation && frame.revision === live.revision)));
        expect(final.every(frame => frame.digest === live.digest)).toBe(true);
        return { live, acks, propagation: Math.max(...final.map(frame => frame.seen - emit)) };
      }
      const together = await complete(initial, peers.map((_, actor) => ({
        actor, id: "same-" + actor, command: intent(insertion(2, String(actor))),
      })));
      const [first, second] = (await summary()).split("\n");
      expect(first).toMatch(/^A[0-9]+lpha$/);
      expect([...first.slice(1, -4)].sort().join("")).toBe(peers.map((_, i) => String(i)).join(""));
      expect(second).toBe("Bravo");
      if (category === "doc" && count === 2) {
        send(peers[0], writers[0], "rollback-fixture", together.live, intent(insertion(2, "Rollback")));
        await peers[0].find(frame => frame.type === "retry" && frame.id === "rollback-fixture");
        expect(fence(await checkpoint())).toEqual(fence(together.live));
        expect(await summary()).toBe(first + "\n" + second);
      }
      const separate = await complete(together.live, [
        { actor: 0, id: "different-a", command: intent(insertion(2, "!")) },
        { actor: 1, id: "different-b", command: intent(insertion(first.length + 4, "?")) },
      ]);
      expect(await summary()).toMatch(/^A![0-9]+lpha\nB\?ravo$/);
      const split = await complete(separate.live, [
        { actor: 0, id: "split", command: intent({ stepType: "replace", from: 4, to: 4, structure: true,
          slice: { openStart: 1, openEnd: 1, content: [{ type: "paragraph" }, { type: "paragraph" }] } }) },
        { actor: 1, id: "follow-source", command: intent(insertion(5, "x")) },
      ]);
      expect((await summary()).split("\n")).toHaveLength(3);
      expect((await summary()).split("\n")[1]).toContain("x");
      const firstPart = (await summary()).split("\n")[0];
      const seam = firstPart.length + 2;
      const joined = await complete(split.live, [
        { actor: 0, id: "join", command: intent({ stepType: "replace", from: seam - 1, to: seam + 1, structure: true }) },
        { actor: 1, id: "format", command: intent({ stepType: "addMark", from: seam + 1, to: seam + 3, mark: { type: "bold" } }) },
      ]);
      const combined = await summary();
      expect(combined.split("\n")).toHaveLength(2);
      expect(combined).toContain("x");
      const tail = combined.split("\n")[0].length + 3;
      const observed = await complete(joined.live, [
        { actor: 0, id: "observed-delete", command: intent({ stepType: "replace", from: tail + 2, to: tail + 4 }) },
        { actor: 1, id: "preserve-unobserved", command: intent(insertion(tail + 3, "~")) },
      ]);
      expect((await summary()).split("\n")[1]).toBe("B?~vo");
      const initialMedia = combined.split("\n")[0].length + 2;
      const media = { type: "attachment", attrs: {
        src: "/api/media/11b44031-7c07-4716-a21e-74b4266" + (category === "doc" ? "d" : "e") + String(count).padStart(4, "0"),
        name: "Synthetic attachment", size: 1, alt: "",
      } };
      const placed = await complete(observed.live, [{ actor: 0, id: "media", command: intent({
        stepType: "replace", from: initialMedia, to: initialMedia, slice: { content: [media] },
      }) }]);
      const target = initialMedia + (await summary()).split("\n")[1].length + 2;
      const moved = await complete(placed.live, [
        { actor: 0, id: "move-media", command: intent(
          { stepType: "replace", from: initialMedia, to: initialMedia + 1 },
          { stepType: "replace", from: target, to: target, slice: { content: [media] } },
        ) },
        { actor: 1, id: "while-moving", command: intent(insertion(2, "Z")) },
      ]);
      const undone = await complete(moved.live, [
        { actor: 1, id: "while-undoing", command: intent(insertion(2, "U")) },
        { actor: 0, id: "undo", command: { kind: "undo" } },
      ]);
      expect(await summary()).toMatch(/U.*Z/);
      const redone = await complete(undone.live, [{ actor: 0, id: "redo", command: { kind: "redo" } }]);
      const repeats = send(peers[0], writers[0], "uncertain-ack", redone.live, intent(insertion(2, "Q")));
      await receipt(peers[0], "uncertain-ack");
      peers[0].ws.close();
      await peers[0].closed;
      const returning = await socket(path, cookies[0]);
      const returned = await returning.find(frame => frame.type === "checkpoint");
      returning.send({ type: "command", request: repeats });
      const duplicate = await receipt(returning, "uncertain-ack");
      expect(duplicate.duplicate).toBe(true);
      expect(fence(duplicate.receipt!)).toEqual(fence(returned));
      const restReceipt = await json<{ duplicate: boolean; receipt: Fence }>(
        await request(path + "/authority/commands", cookies[0], repeats));
      expect(restReceipt.duplicate).toBe(true);
      expect(fence(restReceipt.receipt)).toEqual(fence(returned));
      expect((await summary()).split("Q").length).toBe(2);
      const blocked = await json<{ code: string }>(await request(path + "/authority/commands", cookies[0], {
        ...repeats, id: "untrusted-authoring-base", base: { ...fence(initial), digest: "0".repeat(64) },
      }), 409);
      expect(blocked.code).toBe("intent-conflict");
      const times = together.acks.map(ack => ack.admissionMs!).sort((a, b) => a - b);
      const replayTimes = together.acks.map(ack => ack.replayMs!).sort((a, b) => a - b);
      console.log(JSON.stringify({ engine: native ? "postgres" : "pglite", category, count, sameCursorMs: +together.propagation.toFixed(2),
        admissionMedianMs: +times[Math.floor(times.length / 2)].toFixed(2), replayMedianMs: +replayTimes[Math.floor(replayTimes.length / 2)].toFixed(2) }));
      if (category === "note" && count === 10) {
        console.log(JSON.stringify({ engine: native ? "postgres" : "pglite", baseline, tenParticipantSample: await resources(server.pid) }));
        const latest = await checkpoint();
        const sealed = await json<Fence>(await request(path + "/authority/seal", cookies[0], {
          base: fence(latest), revokeOutstanding: true,
        }));
        await Promise.all([...peers.slice(1), returning].map(peer => peer.find(frame =>
          frame.type === "checkpoint" && frame.generation === sealed.generation && frame.revision === 0)));
        const nextWriter = await register(path, returning, sealed, "after-rollover");
        await json(await request(path + "/authority/commands", cookies[0], {
          base: fence(sealed), id: "rest-live-publish", writerId: nextWriter, command: intent(insertion(2, "R")),
        }));
        await Promise.all([...peers.slice(1), returning].map(peer => peer.find(frame =>
          frame.type === "revision" && frame.generation === sealed.generation && frame.revision === 1)));
        returning.send({ type: "awareness", generation: sealed.generation, value: {
          user: { id: "another-user", name: "Forged user" }, selection: null,
        } });
        await returning.find(frame => frame.type === "notice");
        const structural = { stepType: "replace", from: 4, to: 4, structure: true,
          slice: { openStart: 1, openEnd: 1, content: [{ type: "paragraph" }, { type: "paragraph" }] } };
        const beforeConflict = await checkpoint();
        const other = await register(path, peers[3], beforeConflict, "split-after-rollover");
        send(returning, nextWriter, "first-boundary", beforeConflict, intent(structural));
        await receipt(returning, "first-boundary");
        const alreadySplit = await checkpoint();
        send(peers[3], other, "conflicting-boundary", beforeConflict, intent(structural));
        await peers[3].find(frame => frame.type === "rejected" && frame.id === "conflicting-boundary");
        expect(fence(await checkpoint())).toEqual(fence(alreadySplit));
        // Role change closes the live transport; no further commands or presence from the former collaborator.
        await json(await request(path + "/collaborators/matrix-user-1", cookies[0], undefined, "DELETE"));
        expect(await peers[1].closed).toBe(4403);
        await json(await request("/api/auth/logout", cookies[2], {}));
        expect(await peers[2].closed).toBe(4401);
      }
      for (const peer of [...peers, returning]) { peer.ws.close(); await peer.closed; opened.delete(peer); }
    }
  } finally {
    for (const peer of opened) peer.ws.close();
    await stopChild(server);
    expect(dirname(resolve(data))).toBe(resolve(tmpdir()));
    rmSync(data, { recursive: true, force: true });
  }
}

test("a command ticket carries its authorized generation and session for one use", () => {
  const session = { userId: "member", tokenVersion: 2, expiresAt: Date.now() + 10_000, credentialBinding: "fixture" };
  const issue = () => createCommandWsTicket(session, "document", "recorded-generation");
  const ticket = issue();
  expect(consumeCommandWsTicket(ticket, "document")).toEqual({ ...session, generation: "recorded-generation" });
  expect(consumeCommandWsTicket(ticket, "document")).toBeNull();
  expect(consumeWsTicket(issue(), "document")).toBeNull();
  expect(consumeCommandWsTicket(issue(), "another-document")).toBeNull();
});

test("PGlite real sockets converge across both editors with 2, 5 and 10 authenticated participants", () => realtimeMatrix(), 120_000);
const nativePostgres = process.env.SC05B_PG_TEST_URL?.trim();
test.skipIf(!nativePostgres)("native PostgreSQL realtime transaction concurrency and rollback", () => realtimeMatrix(nativePostgres), 120_000);
