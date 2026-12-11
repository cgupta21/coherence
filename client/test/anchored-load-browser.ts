import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { inflateRawSync } from "node:zlib";
import { chromium, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { AnchoredSlices } from "./prototypes/sc04d/anchored-slices";
import { anchor, app, openWorkspace, redactWorkspace, sync, withWorkspace } from "./workspace-browser-fixture";
import { cohorts, emphasis, loadId, loadPassword, loadTitle, loadUser, prefix, seedRows, splitOffset,
  type Category } from "../../server/test/sc06c-workload";

type Row = { text: string; bold: string };
type Plan = { actor: number; kind: "type" | "mark" | "split" | "join" | "undo" | "redo"; text?: string };
type Fence = { generation: string; revision: number; digest: string };
type Frame = { type: string; id?: string; request?: { id: string; writerId: string }; duplicate?: boolean; receipt?: Fence & { id: string };
  generation?: string; revision?: number; digest?: string; admissionMs?: number; replayMs?: number;
  queueMs?: number; compileMs?: number; code?: string; receivedAt?: number; retryAfterMs?: number };
type Peer = {
  page: Page; context: BrowserContext; actor: number; fault?: "drop" | "interrupt"; repeatNext?: boolean; faults: number;
  sent: Map<string, number>; receipts: Map<string, Frame>; revisions: Map<string, number>;
  sentBytes: number; receivedBytes: number; counts: Record<string, number>; rejected: string[]; duplicates: number;
  retransmits: number; navigations: string[]; networkErrors: string[]; socketCloses: number;
  lastRequest?: NonNullable<Frame["request"]>; pressureReplies: { at: number; id: string; delay: number }[];
};
type Room = {
  id: string; kind: Category; count: number; peers: Peer[]; expected: Row[]; accepted: number; waves: number[];
  outageMs: number; reconnect?: { actor: number; milliseconds: number; socketCloses: number; networkErrors: string[] }[];
  outbox: { actor: number; commands: number; bytes: number }[];
  storage: Awaited<ReturnType<typeof storageSample>>[];
  historyRetry?: { delayMs: number; intervalMs: number; survivedReload: boolean };
};
type Sql = {
  connect(): Promise<void>; end(): Promise<void>;
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
};
const { Client } = createRequire(resolve("../server/package.json"))("pg") as {
  Client: new (options: { connectionString: string; application_name?: string }) => Sql;
};
const database = new URL(process.env.SC06C_TEST_DATABASE_URL ?? "");
assert.equal(database.protocol, "postgresql:");
assert.equal(database.hostname, "127.0.0.1");
assert.match(database.pathname, /^\/coherence_sc06c_[a-z0-9_]+$/);
database.searchParams.set("application_name", "sc06c-backend");
const evidence = process.env.SC06C_EVIDENCE ?? "";
assert.match(evidence, /^[a-z0-9-]+$/);
const reportPath = resolve("../.cache", "sc06c-" + evidence + ".json");
const metricsPath = resolve("../.cache", "sc06c-" + evidence + "-server.jsonl");
const rounds = Number(process.env.SC06C_ROUNDS ?? 26);
const openLoop = process.env.SC06C_OPEN_LOOP === "1";
const selected = (process.env.SC06C_COUNTS ?? "2,5,10").split(",").map(Number);
const mode = process.env.SC06C_ROOMS ?? "paired";
assert.ok(mode === "paired" || mode === "doc" || mode === "note");
const roomKinds: Category[] = mode === "paired" ? ["doc", "note"] : [mode];
assert.ok(Number.isInteger(rounds) && rounds >= 0 && rounds <= 200);
assert.ok(selected.length && selected.every(count => cohorts.some(known => known === count)));
const pace = Number(process.env.SC06C_PACE_MS ?? 650);
assert.ok(Number.isFinite(pace) && pace >= 100 && pace <= 15000);
const timeout = 60_000;

const quantiles = (samples: number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => +(sorted[Math.ceil(sorted.length * p) - 1] ?? 0).toFixed(2);
  return { n: sorted.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: percentile(1) };
};
const key = (frame: { generation?: string; revision?: number; digest?: string }) =>
  frame.generation + ":" + frame.revision + ":" + frame.digest;
const sha = (update: Uint8Array) => createHash("sha256").update(update).digest("hex");

async function peerPage(context: BrowserContext, actor: number, faultable: boolean): Promise<Peer> {
  const page = await context.newPage();
  const peer: Peer = { page, context, actor, faults: 0, sent: new Map(), receipts: new Map(), revisions: new Map(),
    sentBytes: 0, receivedBytes: 0, counts: {}, rejected: [], duplicates: 0, retransmits: 0,
    navigations: [], networkErrors: [], socketCloses: 0, pressureReplies: [] };
  page.on("framenavigated", frame => {
    if (frame === page.mainFrame()) peer.navigations.push(new URL(frame.url()).pathname);
  });
  page.on("requestfailed", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/") || pathname === "/app") {
      peer.networkErrors.push(request.method() + " " + pathname + " " + request.failure()?.errorText);
    }
  });
  page.on("response", response => {
    const { pathname } = new URL(response.url());
    if (response.status() >= 400 && pathname.includes("/authority")) {
      peer.networkErrors.push(response.request().method() + " " + pathname + " HTTP " + response.status());
    }
  });
  page.on("websocket", socket => {
    if (!new URL(socket.url()).pathname.endsWith("/ws/authority")) return;
    socket.on("close", () => { peer.socketCloses++; });
    socket.on("framesent", ({ payload }) => {
      peer.sentBytes += Buffer.byteLength(payload);
      const frame = JSON.parse(String(payload)) as Frame;
      if (frame.request) {
        peer.lastRequest = frame.request;
        if (peer.sent.has(frame.request.id)) peer.retransmits++;
        else peer.sent.set(frame.request.id, performance.now());
      }
    });
    socket.on("framereceived", ({ payload }) => {
      peer.receivedBytes += Buffer.byteLength(payload);
      const frame = JSON.parse(String(payload)) as Frame;
      peer.counts[frame.type] = (peer.counts[frame.type] ?? 0) + 1;
      if (frame.type === "retry" && frame.id && frame.retryAfterMs) {
        peer.pressureReplies.push({ at: performance.now(), id: frame.id, delay: frame.retryAfterMs });
      }
      if (frame.receipt) {
        frame.receivedAt = performance.now();
        if (frame.duplicate) peer.duplicates++;
        if (!frame.duplicate || !peer.receipts.has(frame.receipt.id)) peer.receipts.set(frame.receipt.id, frame);
      }
      if (frame.type === "revision" || frame.type === "checkpoint") {
        const version = key(frame);
        if (!peer.revisions.has(version)) peer.revisions.set(version, performance.now());
      }
      if (frame.type === "rejected") peer.rejected.push(frame.code ?? "unknown");
    });
  });
  if (faultable) await page.routeWebSocket(/\/ws\/authority\?/, route => {
    const server = route.connectToServer();
    route.onMessage(payload => {
      server.send(payload);
      if (peer.repeatNext && (JSON.parse(String(payload)) as Frame).type === "command") {
        peer.repeatNext = false;
        server.send(payload);
      }
    });
    server.onMessage(payload => {
      const frame = JSON.parse(String(payload)) as Frame;
      if (frame.type === "receipt" && peer.fault && !frame.duplicate) {
        const mode = peer.fault;
        peer.fault = undefined;
        peer.faults++;
        if (mode === "interrupt") {
          const closure = { code: 1012, reason: "SC-06C fixture disconnect" };
          void Promise.all([route.close(closure), server.close(closure)]);
        }
        return;
      }
      route.send(payload);
    });
  });
  return peer;
}

async function edit(peer: Peer, plan: Plan) {
  const { page } = peer;
  if (plan.kind === "undo" || plan.kind === "redo") {
    const name = plan.kind === "undo" ? "Undo (Ctrl+Z)" : "Redo (Ctrl+Y)";
    await page.getByRole("button", { name, exact: true }).click({ timeout });
    return;
  }
  await anchor(page).evaluate((node, op) => {
    const editor = (node as HTMLElement & { editor: Editor }).editor;
    const { state, view } = editor;
    let from = -1, size = 0;
    state.doc.forEach((block, offset) => {
      if (block.textContent.startsWith(op.prefix)) { from = offset; size = block.nodeSize; }
    });
    if (from < 0 || !view.editable) throw new Error("The authored lane is unavailable");
    const tr = state.tr;
    if (op.kind === "type") tr.insertText(op.text!, from + size - 1);
    else if (op.kind === "split") tr.split(from + 1 + op.splitAt);
    else if (op.kind === "join") tr.join(from + size);
    else {
      const bold = state.schema.marks.bold;
      const start = from + 1 + op.prefix.length, end = start + op.word.length;
      if (state.doc.rangeHasMark(start, end, bold)) tr.removeMark(start, end, bold);
      else tr.addMark(start, end, bold.create());
    }
    view.dispatch(tr);
  }, { ...plan, prefix: prefix(plan.actor), splitAt: splitOffset(plan.actor), word: emphasis(plan.actor) }, { timeout });
}

function apply(room: Room, plan: Plan) {
  const at = room.expected.findIndex(row => row.text.startsWith(prefix(plan.actor)));
  assert.ok(at >= 0);
  const lane = room.expected[at];
  switch (plan.kind) {
    case "type": lane.text += plan.text; break;
    case "mark": lane.bold = lane.bold ? "" : emphasis(plan.actor); break;
    case "split":
    case "undo": {
      const offset = splitOffset(plan.actor);
      room.expected.splice(at, 1, { ...lane, text: lane.text.slice(0, offset) }, { text: lane.text.slice(offset), bold: "" });
      break;
    }
    case "join":
    case "redo":
      lane.text += room.expected[at + 1].text;
      room.expected.splice(at + 1, 1);
      break;
  }
}

async function views(room: Room, peers = room.peers) {
  await Promise.all(peers.map(async ({ page }) => {
    await page.waitForFunction(expected => {
      const element = document.querySelector('[data-editor-format="anchored-slices/1"] .tiptap') as (HTMLElement & { editor: Editor }) | null;
      const rows: Row[] = [];
      element?.editor.state.doc.forEach(block => {
        let bold = "";
        block.forEach(child => { if (child.marks.some(mark => mark.type.name === "bold")) bold += child.text ?? ""; });
        rows.push({ text: block.textContent, bold });
      });
      return JSON.stringify(rows) === expected;
    }, JSON.stringify(room.expected), { timeout, polling: 100 });
  }));
}

async function drained(peers: Peer[], required?: { id: string; generation: string }) {
  await Promise.all(peers.map(async ({ page }) => {
    await page.waitForFunction(current => {
      if (!document.querySelector('[title="Synced"]')) return false;
      const keys = Object.keys(localStorage).filter(key => key.startsWith("coherence_command_outbox_v1:"));
      const busy = keys.some(key => {
        const data = JSON.parse(localStorage.getItem(key) ?? "null");
        return data?.branch?.items.some((item: { outcome?: string }) => !item.outcome);
      });
      if (busy || !current) return !busy;
      const scope = keys.find(key => key.endsWith(":" + current.id));
      return !!scope && JSON.parse(localStorage.getItem(scope) ?? "null")?.branch?.base.generation === current.generation;
    }, required ?? null, { timeout, polling: 125 });
    await sync(page);
  }));
}

const typing = (actor: number, label: string): Plan => ({ actor, kind: "type", text: " " + label + "-" + actor });

async function wave(room: Room, plans: Plan[]) {
  assert.ok(plans.length > 0 && plans.length <= 128 - room.accepted % 128);
  const start = performance.now();
  await Promise.all(plans.map(async (plan, index) => {
    if (index) await sleep(index * 11);
    await edit(room.peers[plan.actor], plan);
  }));
  plans.forEach(plan => apply(room, plan));
  room.accepted += plans.length;
  try {
    await views(room);
    room.waves.push(performance.now() - start);
    if (room.accepted % 128 === 0) {
      const response = await room.peers[0].context.request.get(app + "/api/docs/" + room.id + "/authority", { maxRetries: 2 });
      assert.ok(response.ok());
      const next = await response.json() as Fence;
      assert.equal(next.revision, 0);
      await drained(room.peers, { id: room.id, generation: next.generation });
    } else await drained(room.peers);
    assert.deepEqual(room.peers.flatMap(peer => peer.rejected), []);
  } catch (error) {
    console.error("Wave failed", room.id, room.accepted, plans.map(plan => [plan.actor, plan.kind]),
      await Promise.all(room.peers.map(peer => peer.page.getByRole("alert").allTextContents())));
    throw error;
  }
  await sleep(Math.max(0, pace - (performance.now() - start)));
}

function sustainedPlans(room: Room, round: number, count: number) {
  return room.peers.slice(0, count).map(({ actor }): Plan =>
    round % 7 === 0 && actor % 2 === 0 ? { actor, kind: "mark" } : typing(actor, "draft-" + (round + 1)));
}

// Schedule independently of convergence inside each writer generation. At a
// planned seal the next generation must register new writer identities.
async function offeredWorkload(rooms: Room[], sql: Sql) {
  const windows: unknown[] = [];
  // Keep the short overload inside a single generation so registration pauses
  // cannot turn it into a series of smaller bursts.
  const burstStart = rooms[0].count === 5 ? 18 : 10;
  for (let round = 0; round < rounds;) {
    const firstRound = round;
    let offeredForMs = 0;
    const phases: { name: string; startMs: number; endMs: number }[] = [];
    const schedules = rooms.map(room => ({ room, plans: [] as { plan: Plan; due: number }[], revision: room.accepted % 128 }));
    for (; round < rounds && schedules.every(schedule => schedule.revision < 128); round++) {
      const burst = process.env.SC06D1_BURST === "1";
      const phase = !burst || round < burstStart ? "steady" : round < burstStart + 8 ? "overload" : "recovery";
      const interval = phase === "overload" ? 250 : pace;
      if (phases.at(-1)?.name !== phase) phases.push({ name: phase, startMs: offeredForMs, endMs: offeredForMs });
      phases[phases.length - 1].endMs += interval;
      for (const schedule of schedules) {
        const { room, revision } = schedule;
        const plans = sustainedPlans(room, round, Math.min(room.count, 128 - revision));
        plans.forEach((plan, index) => schedule.plans.push({ plan, due: offeredForMs + index * 11 }));
        schedule.revision += plans.length;
      }
      offeredForMs += interval;
    }
    const startedAt = Date.now(), start = performance.now();
    const report = await Promise.all(schedules.map(async ({ room, plans }) => {
      const lanes = room.peers.map(() => Promise.resolve());
      const authored: number[] = [], authorLag: number[] = [];
      for (const { plan, due } of plans) {
        lanes[plan.actor] = lanes[plan.actor].then(async () => {
          const wait = start + due - performance.now();
          if (wait > 0) await sleep(wait);
          await edit(room.peers[plan.actor], plan);
          const elapsed = performance.now() - start;
          authored.push(elapsed);
          authorLag.push(elapsed - due);
        });
      }
      await Promise.all(lanes);
      for (const { plan } of plans) apply(room, plan);
      room.accepted += plans.length;
      await views(room);
      if (room.accepted % 128 === 0) {
        const boundary = await storageSample(room, sql);
        assert.equal(boundary.revision, 0);
        await drained(room.peers, { id: room.id, generation: boundary.generation });
        room.storage.push(boundary);
      } else await drained(room.peers);
      const allViewsMs = performance.now() - start;
      const receipts = room.peers.flatMap(peer => [...peer.receipts.values()].flatMap(frame =>
        frame.receivedAt !== undefined && frame.receivedAt >= start ? [frame.receivedAt - start] : []));
      assert.equal(receipts.length, plans.length);
      assert.deepEqual(room.peers.flatMap(peer => peer.rejected), []);
      const lastReceiptMs = Math.max(...receipts);
      const samples = Array.from({ length: Math.ceil(offeredForMs / 1000) }, (_, index) => {
        const atMs = Math.min((index + 1) * 1000, offeredForMs);
        return { atMs, offered: plans.filter(item => item.due < atMs).length,
          authored: authored.filter(at => at <= atMs).length, receipts: receipts.filter(at => at <= atMs).length };
      });
      const backlog = (atMs: number) => plans.filter(item => item.due <= atMs).length - receipts.filter(at => at <= atMs).length;
      const phaseResults = phases.map(phase => {
        // Each writer submits one durable request at a time. Match that writer's
        // ordered receipts to its offers, even while subsequent offers continue.
        const completions = room.peers.flatMap(peer => {
          const lane = plans.filter(item => item.plan.actor === peer.actor);
          const times = [...peer.receipts.values()].flatMap(frame =>
            frame.receivedAt !== undefined && frame.receivedAt >= start ? [frame.receivedAt - start] : []).sort((a, b) => a - b);
          assert.equal(times.length, lane.length);
          return times.filter((_, i) => lane[i].due >= phase.startMs && lane[i].due < phase.endMs);
        });
        return { ...phase, offers: completions.length, lastReceiptMs: Math.max(...completions),
          pendingAtEnd: plans.filter(item => item.due < phase.endMs).length - receipts.filter(at => at <= phase.endMs).length };
      });
      return { room: room.id, offers: plans.length, offeredForMs, authorLag: quantiles(authorLag),
        lastReceiptMs, allViewsMs, peakBacklog: Math.max(...plans.map(({ due }) => backlog(due))),
        tailBacklog: backlog(offeredForMs), samples, phases: phaseResults };
    }));
    windows.push({ firstRound: firstRound + 1, lastRound: round, startedAt, report });
    console.info("SC-06C scheduled window verified", firstRound + 1, round, report.map(item => [item.room, item.tailBacklog]));
    await sleep(Math.max(0, start + offeredForMs - performance.now()));
  }
  return windows;
}

async function outbox(peer: Peer, id: string) {
  return peer.page.evaluate(docId => {
    const name = Object.keys(localStorage).find(key => key.startsWith("coherence_command_outbox_v1:") && key.endsWith(":" + docId));
    const raw = name && localStorage.getItem(name);
    if (!raw) throw new Error("Missing scoped outbox");
    return { bytes: new TextEncoder().encode(raw).byteLength, commands: JSON.parse(raw).branch.items.length, raw };
  }, id);
}

async function retryHistoryAfterReload(room: Room, sql: Sql) {
  const peer = room.peers[0], previous = peer.lastRequest;
  assert.ok(previous && peer.receipts.has(previous.id));
  const url = app + "/api/docs/" + room.id + "/authority/commands";
  await sql.query("BEGIN");
  const requests = [];
  let pendingId = "";
  try {
    // Two identical REST replays occupy the writer's two admission slots behind
    // a real SQL row lock. A third replay and the browser edit receive guidance.
    await sql.query("SELECT id FROM documents WHERE id=$1 FOR UPDATE", [room.id]);
    for (let i = 0; i < 3; i++) requests.push(peer.context.request.post(url, { headers: { Origin: app }, data: previous }));
    const busy = await Promise.race(requests);
    assert.equal(busy.status(), 429);
    assert.equal(busy.headers()["retry-after"], "1");
    assert.equal((await busy.json()).code, "authority-busy");
    const initial = peer.pressureReplies.length;
    await edit(peer, { actor: 0, kind: "undo" });
    await expect.poll(() => peer.pressureReplies.length, { timeout }).toBeGreaterThanOrEqual(initial + 2);
    const [first, second] = peer.pressureReplies.slice(initial);
    pendingId = first.id;
    assert.equal(second.id, pendingId);
    assert.equal(first.delay, 1000);
    const intervalMs = second.at - first.at;
    assert.ok(intervalMs >= first.delay - 50, "the browser retried ahead of server guidance");
    const saved = (await outbox(peer, room.id)).raw;
    assert.equal(JSON.parse(saved).branch.history.id, pendingId);
    assert.equal(peer.receipts.has(pendingId), false);
    assert.equal((await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM document_command_receipts WHERE doc_id=$1", [room.id])).rows[0].n, room.accepted);
    await expect(peer.page.getByTitle("Saving", { exact: true })).toBeVisible();
    await peer.page.reload();
    assert.equal((await outbox(peer, room.id)).raw, saved);
    await peer.page.getByRole("heading", { name: loadTitle(room.kind, room.count), exact: true }).click();
    room.historyRetry = { delayMs: first.delay, intervalMs, survivedReload: true };
  } finally { await sql.query("ROLLBACK"); }
  const replies = await Promise.all(requests);
  assert.deepEqual(replies.map(reply => reply.status()).sort(), [200, 200, 429]);
  for (const response of replies.filter(reply => reply.ok())) assert.equal((await response.json()).duplicate, true);
  apply(room, { actor: 0, kind: "undo" });
  room.accepted++;
  await views(room);
  await drained(room.peers);
  assert.ok(peer.receipts.has(pendingId));
  assert.equal((await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM document_command_receipts WHERE doc_id=$1 AND request_id=$2", [room.id, pendingId])).rows[0].n, 1);
  await wave(room, [{ actor: 0, kind: "redo" }]);
}

async function offline(rooms: Room[], contexts: BrowserContext[], ceiling: boolean) {
  const paused = contexts.slice(0, 2);
  let reconnect = 0;
  const networkStart = new Map<Peer, { errors: number; closes: number }>();
  await Promise.all(paused.map(context => context.setOffline(true)));
  try {
    await Promise.all(rooms.map(async room => {
      await Promise.all(room.peers.slice(0, 2).map(async peer => {
        await expect(peer.page.getByTitle("Offline — changes saved locally")).toBeVisible({ timeout });
        const limit = ceiling && room.kind === "note" && peer.actor === 0 ? 32 : 4;
        const authorship = Array.from({ length: limit }, (_, index) => typing(peer.actor, "offline-" + (index + 1)));
        for (const plan of authorship) await edit(peer, plan);
        const { raw, bytes, commands } = await outbox(peer, room.id);
        assert.equal(commands, limit);
        room.outbox.push({ actor: peer.actor, commands, bytes });
        if (limit === 32) {
          await edit(peer, typing(peer.actor, "blocked"));
          await expect(peer.page.getByRole("alert").filter({ hasText: /command limit reached/i })).toBeVisible({ timeout });
          assert.equal((await outbox(peer, room.id)).raw, raw);
        }
        authorship.forEach(plan => apply(room, plan));
        room.accepted += limit;
      }));
      if (room.count > 2) {
        const online = typing(2, "during-outage");
        await edit(room.peers[2], online);
        await drained(room.peers.slice(2));
        apply(room, online);
        room.accepted++;
      }
    }));
  } finally {
    for (const room of rooms) for (const peer of room.peers.slice(0, 2)) {
      networkStart.set(peer, { errors: peer.networkErrors.length, closes: peer.socketCloses });
    }
    reconnect = performance.now();
    await Promise.all(paused.map(context => context.setOffline(false)));
  }
  await Promise.all(rooms.map(async room => {
    try {
      const recovered = Promise.all(room.peers.slice(0, 2).map(async peer => {
        await drained([peer]);
        const before = networkStart.get(peer)!;
        return { actor: peer.actor, milliseconds: +(performance.now() - reconnect).toFixed(2),
          socketCloses: peer.socketCloses - before.closes, networkErrors: peer.networkErrors.slice(before.errors) };
      }));
      // Attach the individual observations to the same failure path as convergence.
      const [reconnectTimes] = await Promise.all([recovered, views(room)]);
      room.reconnect = reconnectTimes;
      await drained(room.peers);
    } catch (error) {
      const states = await Promise.all(room.peers.map(async ({ page, actor, navigations, socketCloses, rejected, counts, networkErrors }) => ({
        actor, navigations, socketCloses, rejected, counts, networkErrors: networkErrors.slice(-20),
        browser: await page.locator("html").evaluate((_node, id) => {
          const key = Object.keys(localStorage).find(key => key.startsWith("coherence_command_outbox_v1:") && key.endsWith(":" + id));
          const draft = key && JSON.parse(localStorage.getItem(key) ?? "null");
          return { online: navigator.onLine, editor: !!document.querySelector(".tiptap"),
            sync: [...document.querySelectorAll("[title]")].map(node => node.getAttribute("title")).filter(value => value && /Synced|Offline|Connecting|Saving/.test(value)),
            alerts: [...document.querySelectorAll('[role="alert"]')].map(node => node.textContent),
            outcome: draft?.branch?.items?.map((item: { outcome?: string }) => item.outcome ?? "pending") };
        }, room.id, { timeout: 2000 }).catch(() => null),
      })));
      console.error("Offline reconnect failed", room.id, JSON.stringify(states));
      throw error;
    }
    room.outageMs = performance.now() - reconnect;
    assert.deepEqual(room.peers.flatMap(peer => peer.rejected), []);
  }));
}

const execute = promisify(execFile);
async function heap(browser: Browser, pages: Page[]) {
  const data = await Promise.all(pages.map(async page => {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send("HeapProfiler.collectGarbage");
      return await cdp.send("Runtime.getHeapUsage");
    } finally { await cdp.detach(); }
  }));
  const cdp = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const ids = processInfo.map(item => item.id);
    assert.ok(ids.every(id => Number.isSafeInteger(id) && id > 0));
    let workingSetBytes: number | null = null;
    if (process.platform === "win32" && ids.length) {
      const { stdout } = await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "(Get-Process -Id " + ids.join(",") + " -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum"],
      { windowsHide: true, timeout: 6000 });
      workingSetBytes = Number(stdout.trim()) || null;
    }
    return { pageHeapBytes: data.reduce((sum, item) => sum + item.usedSize, 0),
      renderers: processInfo.filter(item => item.type === "renderer").length,
      cpuSeconds: processInfo.reduce((sum, item) => sum + item.cpuTime, 0), processes: processInfo.length, workingSetBytes };
  } finally { await cdp.detach(); }
}

async function storedRoom(sql: Sql, id: string) {
  const [record] = (await sql.query<{
    update: Buffer; content_text: string; digest: string; revision: number; generation: string;
    journals: number; journal_bytes: string; receipts: number; receipt_row_bytes: string;
    authored: number; authorship_bytes: string; archives: number; archive_payload_bytes: string; archive_original_bytes: string; base_bytes: number;
  }>(`SELECT d.document_state AS update, d.content_text, h.digest, h.revision, h.generation, octet_length(h.base_state) AS base_bytes,
    (SELECT count(*)::int FROM document_command_entries WHERE doc_id = d.id) AS journals,
    (SELECT coalesce(sum(octet_length(action)), 0) FROM document_command_entries WHERE doc_id = d.id) AS journal_bytes,
    (SELECT count(*)::int FROM document_command_receipts WHERE doc_id = d.id) AS receipts,
    (SELECT coalesce(sum(pg_column_size(r)), 0) FROM document_command_receipts r WHERE r.doc_id = d.id) AS receipt_row_bytes,
    (SELECT count(*)::int FROM document_offline_authorship WHERE doc_id = d.id) AS authored,
    (SELECT coalesce(sum(octet_length(authored)), 0) FROM document_offline_authorship WHERE doc_id = d.id) AS authorship_bytes,
    (SELECT count(*)::int FROM document_command_archives WHERE doc_id = d.id) AS archives,
    (SELECT coalesce(sum(octet_length(payload)), 0) FROM document_command_checkpoint_blobs WHERE doc_id = d.id) AS archive_payload_bytes,
    (SELECT coalesce(sum(size_bytes), 0) FROM document_command_checkpoint_blobs WHERE doc_id = d.id) AS archive_original_bytes
    FROM documents d JOIN document_command_heads h ON h.doc_id=d.id WHERE d.id=$1`, [id])).rows;
  assert.ok(record);
  return record;
}

async function storageSample(room: Pick<Room, "id" | "accepted" | "peers">, sql: Sql) {
  const { update, content_text, ...sizes } = await storedRoom(sql, room.id);
  const history = await room.peers[0].context.request.get(app + "/api/docs/" + room.id + "/authority/history", { maxRetries: 2 });
  assert.ok(history.ok());
  return { accepted: room.accepted, ...sizes, visibleUnits: content_text.length, liveBytes: update.length,
    usage: (await history.json()).usage as { checkpointBytes: number; retainedBytes: number } };
}

function projectedRows(update: Uint8Array) {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, update);
    const model = new AnchoredSlices(doc);
    try {
      assert.equal(model.layout().rejected.length, 0);
      const rows: Row[] = [];
      model.document.forEach(block => {
        let bold = "";
        block.forEach(child => { if (child.marks.some(mark => mark.type.name === "bold")) bold += child.text ?? ""; });
        rows.push({ text: block.textContent, bold });
      });
      assert.equal(model.index().spans[0].id, "p0");
      return rows;
    } finally { model.destroy(); }
  } finally { doc.destroy(); }
}

async function verify(room: Room, sql: Sql) {
  await views(room);
  const path = app + "/api/docs/" + room.id + "/authority";
  const response = await room.peers[0].context.request.get(path, { maxRetries: 2 });
  assert.ok(response.ok());
  const checkpoint = await response.json() as Fence & { update: string };
  const stored = await storedRoom(sql, room.id);
  const metrics = await storageSample(room, sql);
  assert.equal(stored.receipts, room.accepted);
  assert.equal(stored.journals, room.accepted);
  assert.equal(stored.archives, Math.floor(room.accepted / 128));
  assert.deepEqual(key(stored), key(checkpoint));
  assert.equal(stored.revision, room.accepted % 128);
  assert.equal(stored.content_text, room.expected.map(row => row.text).join("\n"));
  assert.equal(sha(stored.update), stored.digest);
  assert.deepEqual(Buffer.from(checkpoint.update, "base64"), stored.update);
  const seals = (await sql.query<{ reason: string; digests: string[]; sizes: number[]; base: Buffer; head: Buffer }>(
    `SELECT s.reason, ARRAY[s.base_digest, s.checkpoint_digest] AS digests,
      ARRAY[b.size_bytes, c.size_bytes] AS sizes, b.payload AS base, c.payload AS head
    FROM document_command_seals s
    JOIN document_command_checkpoint_blobs b ON b.doc_id=s.doc_id AND b.digest=s.base_digest
    JOIN document_command_checkpoint_blobs c ON c.doc_id=s.doc_id AND c.digest=s.checkpoint_digest
    WHERE s.doc_id=$1 ORDER BY s.sealed_at`, [room.id])).rows;
  assert.equal(seals.length, stored.archives);
  for (const [index, seal] of seals.entries()) {
    assert.equal(seal.reason, "capacity");
    const digests = [index, index + 1].map(boundary => room.storage.find(sample => sample.accepted === boundary * 128)?.digest);
    assert.deepEqual(seal.digests, digests);
    for (const [checkpoint, payload] of [seal.base, seal.head].entries()) {
      const bytes = inflateRawSync(payload, { maxOutputLength: seal.sizes[checkpoint] });
      assert.equal(bytes.length, seal.sizes[checkpoint]);
      assert.equal(sha(bytes), seal.digests[checkpoint]);
    }
  }
  assert.deepEqual(projectedRows(stored.update), room.expected);
  const admit: number[] = [], replay: number[] = [], wire: number[] = [], queue: number[] = [], compile: number[] = [];
  for (const peer of room.peers) for (const [id, frame] of peer.receipts) {
    if (!frame.duplicate && frame.admissionMs !== undefined) admit.push(frame.admissionMs);
    if (!frame.duplicate && frame.replayMs !== undefined) replay.push(frame.replayMs);
    if (!frame.duplicate && frame.queueMs !== undefined) queue.push(frame.queueMs);
    if (!frame.duplicate && frame.compileMs !== undefined) compile.push(frame.compileMs);
    const emit = peer.sent.get(id);
    const observed = room.peers.map(item => item.revisions.get(key(frame.receipt!)));
    if (emit !== undefined && observed.every(at => at !== undefined)) wire.push(Math.max(...observed as number[]) - emit);
  }
  return { room: room.id, writers: room.count, ...metrics, storage: [...room.storage, metrics],
    admission: quantiles(admit), replay: quantiles(replay), queue: quantiles(queue), compile: quantiles(compile), toLastWire: quantiles(wire),
    toAllReplicas: quantiles(room.waves), reconnectMs: +room.outageMs.toFixed(2), reconnect: room.reconnect, outbox: room.outbox,
    wireBytes: room.peers.reduce((sum, peer) => sum + peer.receivedBytes + peer.sentBytes, 0),
    frames: room.peers.reduce((counts, peer) => {
      for (const [type, value] of Object.entries(peer.counts)) counts[type] = (counts[type] ?? 0) + value;
      return counts;
    }, {} as Record<string, number>),
    faults: room.peers.reduce((sum, peer) => sum + peer.faults, 0), historyRetry: room.historyRetry,
    retransmits: room.peers.reduce((sum, peer) => sum + peer.retransmits, 0),
    duplicates: room.peers.reduce((sum, peer) => sum + peer.duplicates, 0) };
}

async function openingWorkload(rooms: Room[], contexts: BrowserContext[], count: number, sql: Sql) {
  const waveRooms = (plan: (room: Room) => Plan[]) => Promise.all(rooms.map(room => wave(room, plan(room))));
  await waveRooms(room => room.peers.map(({ actor }) => typing(actor, "opening")));
  await waveRooms(room => room.peers.map(({ actor }) => ({ actor, kind: "mark" })));
  for (const kind of ["split", "join", "undo", "redo"] as const) {
    if (kind === "undo" && process.env.SC06D1_CONSTRAINED === "1" && (count === 2 || process.env.SC06D1_BURST === "1")) {
      await retryHistoryAfterReload(rooms[0], sql);
    }
    await waveRooms(room => room.peers.map(({ actor }) => actor === 0 ? { actor, kind } : typing(actor, kind + "-peer")));
  }
  if (count === 2) {
    for (const room of rooms) {
      room.peers[0].fault = room.kind === "doc" ? "drop" : "interrupt";
      room.peers[0].repeatNext = true;
    }
    await waveRooms(room => room.peers.map(({ actor }) => typing(actor, "fault")));
    for (const room of rooms) {
      assert.equal(room.peers[0].faults, 1);
      assert.ok(room.peers[0].duplicates >= 1, "An interrupted acknowledgement must retry the same durable request");
    }
  }
  await offline(rooms, contexts, count === 5);
  await Promise.all(rooms.map(async room => room.storage.push(await storageSample(room, sql))));
  console.info("SC-06C reconnect verified", count);
}

async function run() {
  const source = process.env.SC06D1_FROM_EVIDENCE;
  type Previous = { results: Awaited<ReturnType<typeof verify>>[]; recovery: unknown };
  let previous: Previous | undefined;
  if (source) {
    assert.match(source, /^[a-z0-9-]+$/);
    previous = JSON.parse(readFileSync(resolve("../.cache", "sc06c-" + source + ".json"), "utf8")) as Previous;
    assert.ok(previous.recovery, "The source benchmark must have completed verification");
  }
  const sql = new Client({ connectionString: database.toString(), application_name: "sc06c-observer" });
  await sql.connect();
  const results: unknown[] = [];
  const summaries: unknown[] = [];
  try {
    await withWorkspace(async front => {
      const browser = await chromium.launch({ args: ["--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"] });
      try {
        const idleBrowser = await heap(browser, []);
        for (const count of cohorts.filter(value => selected.includes(value))) {
          const contexts = await Promise.all(Array.from({ length: count }, () => browser.newContext({ serviceWorkers: "block" })));
          try {
            for (const [actor, context] of contexts.entries()) {
              const response = await context.request.post(app + "/api/auth/login", {
                headers: { Origin: app }, data: { email: loadUser(actor) + "@example.test", password: loadPassword },
              });
              assert.equal(response.status(), 200, response.ok() ? undefined : redactWorkspace(await response.text()));
            }
            const rooms: Room[] = [];
            for (const kind of roomKinds) {
              const peers = await Promise.all(contexts.map((context, actor) => peerPage(context, actor, count === 2 && actor === 0)));
              const title = loadTitle(kind, count);
              await Promise.all(peers.map(async ({ page }) => {
                await openWorkspace(page);
                await page.getByRole("heading", { name: title, exact: true }).click({ timeout });
                await expect(anchor(page)).toBeEditable({ timeout });
              }));
              const room: Room = { id: loadId(kind, count), kind, count, peers, expected: seedRows(kind, count).map(text => ({ text, bold: "" })),
                accepted: 0, waves: [], outageMs: 0, outbox: [], storage: [] };
              if (previous) {
                const prior = previous.results.find(entry => entry.room === room.id);
                assert.ok(prior);
                const stored = await storedRoom(sql, room.id);
                assert.equal(sha(stored.update), prior.digest);
                assert.equal(key(stored), key(prior));
                assert.equal(stored.receipts, prior.accepted);
                assert.equal(stored.journals, prior.accepted);
                room.expected = projectedRows(stored.update);
                assert.equal(stored.content_text, room.expected.map(row => row.text).join("\n"));
                room.accepted = prior.accepted;
                room.storage.push(...prior.storage);
              }
              await views(room);
              room.storage.push(await storageSample(room, sql));
              rooms.push(room);
            }
            console.info("SC-06C cohort ready", mode, count);
            const pages = rooms.flatMap(room => room.peers.map(peer => peer.page));
            const before = await heap(browser, pages);
            const started = Date.now();
            if (!previous) await openingWorkload(rooms, contexts, count, sql);
            const editsStarted = Date.now();
            const openingCounts = rooms.map(room => room.accepted);
            const scheduled = openLoop ? await offeredWorkload(rooms, sql) : undefined;
            for (let round = 0; !openLoop && round < rounds; round++) {
              await Promise.all(rooms.map(room => wave(room, sustainedPlans(room, round, Math.min(count, 128 - room.accepted % 128)))));
              await Promise.all(rooms.filter(room => room.accepted % 128 === 0).map(async room =>
                room.storage.push(await storageSample(room, sql))));
              if ((round + 1) % 8 === 0) console.info("SC-06C editing", count, round + 1, rooms.map(room => room.accepted).join("/"));
            }
            const ended = Date.now();
            const after = await heap(browser, pages);
            const verified = await Promise.all(rooms.map(room => verify(room, sql)));
            results.push(...verified);
            console.info("SC-06C cohort verified", count, verified.map(result => [result.accepted, result.archives]));
            summaries.push({ count, started, editsStarted, ended, before, after, scheduled, fromEvidence: source, openingCounts,
              sustained: rooms.map((room, index) => ({
                room: room.id, accepted: room.accepted - openingCounts[index],
                toAllReplicas: openLoop ? undefined : quantiles(rounds ? room.waves.slice(-rounds) : []),
              })) });
          } finally { await Promise.all(contexts.map(context => context.close())); }
          summaries.push({ count, afterClose: await heap(browser, []) });
          writeFileSync(reportPath, JSON.stringify({ mode, rounds, pace, openLoop, idleBrowser, results, summaries }, null, 2));
        }
        const idleMs = Number(process.env.SC06C_IDLE_MS ?? 33_000);
        assert.ok(Number.isFinite(idleMs) && idleMs >= 0 && idleMs <= 120_000);
        await sleep(idleMs);
        const recovery = await heap(browser, []);
        const last = JSON.parse(readFileSync(metricsPath, "utf8").trim().split("\n").at(-1)!);
        assert.equal(last.command.rooms, 0);
        assert.equal(last.command.peers, 0);
        assert.equal(last.command.checkpointBytes, 0);
        assert.equal(last.command.presenceViews, 0);
        for (const metric of ["queued", "queuedBytes", "documents", "activeWrites", "waitingWrites", "registering", "controlReads", "controlWaiters"]) {
          assert.equal(last.admission[metric], 0, metric + " after disconnect");
        }
        if (process.env.SC06D1_CONSTRAINED === "1") {
          assert.equal(last.resourceLimit.processCommitBytes, 512 * 1024 ** 2);
          assert.ok(last.resourceLimit.peakCommitBytes <= last.resourceLimit.processCommitBytes);
        }
        if (selected.includes(2) && !previous) assert.ok(last.command.coalescedRetries >= roomKinds.length, "Overlapping retries must coalesce");
        const connections = (await sql.query(`SELECT application_name, state, count(*)::int AS count
          FROM pg_stat_activity WHERE datname=current_database() GROUP BY application_name,state ORDER BY application_name,state`)).rows;
        const [pg] = (await sql.query("SELECT pg_database_size(current_database())::int AS bytes, version()")).rows;
        writeFileSync(reportPath, JSON.stringify({ mode, rounds, pace, openLoop, idleBrowser, results, summaries, recovery, last, connections, pg }, null, 2));
        assert.doesNotMatch(front.stdout + front.stderr, /Yjs was already imported/);
      } finally { await browser.close(); }
    }, { databaseUrl: database.toString(), metricsPath, preload: "./test/sc06c-resource-probe.ts" });
  } finally { await sql.end(); }
}

void run().catch((error: unknown) => {
  console.error(redactWorkspace(error instanceof Error ? error.stack ?? error.message : String(error)));
  process.exitCode = 1;
});
