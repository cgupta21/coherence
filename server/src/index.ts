import { createHash } from "node:crypto";
import { handleApi, corsHeaders, runSocketCommand, securityHeaders, ORIGIN } from "./api";
import { getUser, parseCookies, roleFor, verifyToken, verifyTokenVersion, type UserRow } from "./auth";
import { db, closeDatabase } from "./db";
import { closeAllConnections, disposeAllRooms, flushAll, getRoom, onClose, onMessage, onOpen, releaseIdleRoom, revalidateConnections } from "./sync";
import { consumeCommandWsTicket, consumeWsTicket } from "./ticket";
import { shutdown } from "./shutdown";
import { CODE_FORMAT, CODE_FORMAT_CLOSE } from "./codeWorkspace";
import { sessionFresh, type Session } from "./session";
import { MAX_SYNC_FRAME_BYTES } from "./syncLimits";
import { LEGACY_DOCUMENT_FORMAT } from "./documentFormat";
import { authorityPreview, experimentalAuthorityEnabled } from "./authorityPreview";
import { commandSocketAccess, CommandAuthorityError } from "./commandAuthority";
import {
  closeCommandSocket, closeCommandSockets, commandSocketMessage, openCommandSocket, revalidateCommandSockets, type ServerSocketData,
} from "./commandSocket";

const PORT = Number(process.env.PORT ?? 4000);
let retired = false;
let stopRequested = false;

async function handleRequest(req: Request, srv: Bun.Server<ServerSocketData>) {
  const url = new URL(req.url);
  const sec = securityHeaders();

  if (url.pathname === "/ws" || url.pathname === "/ws/authority") {
    const commandMode = url.pathname === "/ws/authority";
    if (commandMode && !experimentalAuthorityEnabled) return new Response("Not found", { status: 404, headers: sec });
    // --- Authentication ---------------------------------------------------------------
    // Browsers connect directly to the WebSocket server using a short-lived single-use ticket
    // (?ticket=...) fetched via the first-party API, or the HttpOnly session cookie attached to
    // the handshake. Scripts and tests may send "Authorization: Bearer <jwt>".
    // A raw session token in the URL is NOT accepted.
    const authHeader = req.headers.get("authorization") ?? "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
    const cookieToken = parseCookies(req.headers.get("cookie"))["coherence_token"] || null;
    const ticketParam = url.searchParams.get("ticket")?.trim() || null;
    const docId = url.searchParams.get("doc") ?? "";

    // --- Origin check (cross-site WebSocket hijacking) ----------------------------------
    // Any supplied Origin header must match our front end. A cookie-authenticated
    // connection MUST carry an Origin header matching our front end.
    const wsOrigin = req.headers.get("origin");
    const usedCookie = !bearer && !ticketParam && !!cookieToken;
    if (wsOrigin && wsOrigin !== ORIGIN) {
      return new Response("Forbidden", { status: 403, headers: sec });
    }
    if (usedCookie && wsOrigin !== ORIGIN) {
      return new Response("Forbidden", { status: 403, headers: sec });
    }

    let user: UserRow | null = null;
    let session: Session;
    let binding: string | undefined;
    let ticketGeneration: string | undefined;
    const bind = (token: string) => createHash("sha256").update(token.split(".", 2).join(".")).digest("hex");
    if (ticketParam) {
      // Ticket is single-use, 60s max, and bound to the user id and document id.
      const commandTicket = commandMode ? consumeCommandWsTicket(ticketParam, docId) : null;
      const ticketSession = commandMode ? commandTicket : consumeWsTicket(ticketParam, docId);
      if (!ticketSession) {
        return new Response("Unauthorized", { status: 401, headers: sec });
      }
      session = ticketSession;
      binding = commandTicket?.credentialBinding;
      ticketGeneration = commandTicket?.generation;
      if (bearer || cookieToken) {
        const accompanying = verifyToken(bearer || cookieToken);
        if (accompanying.userId !== session.userId || accompanying.tokenVersion !== session.tokenVersion || accompanying.expiresAt === null ||
            !sessionFresh({ expiresAt: accompanying.expiresAt }) || (binding && bind((bearer || cookieToken)!) !== binding)) {
          return new Response("Unauthorized", { status: 401, headers: sec });
        }
      }
    } else {
      const credential = bearer || cookieToken;
      const tokenPayload = verifyToken(credential);
      if (!tokenPayload.userId || tokenPayload.tokenVersion === null || tokenPayload.expiresAt === null) {
        return new Response("Unauthorized", { status: 401, headers: sec });
      }
      session = { userId: tokenPayload.userId, tokenVersion: tokenPayload.tokenVersion, expiresAt: tokenPayload.expiresAt };
      if (commandMode) binding = bind(credential!);
    }

    // --- Authorisation: before the room is loaded or the socket upgraded ------------------
    if (commandMode) {
      if (!binding) return new Response("Unauthorized", { status: 401, headers: sec });
      const commandSession = { ...session, credentialBinding: binding };
      try {
        const { role: current, generation, name, avatar } = await commandSocketAccess(docId, commandSession);
        if (ticketGeneration !== undefined && ticketGeneration !== generation) return new Response("Generation changed", { status: 409, headers: sec });
        if (shutdown.reason) return new Response("Server restarting", { status: 503, headers: sec });
        const ok = srv.upgrade(req, { data: {
          docId, userId: session.userId, userName: name, userAvatar: avatar, role: current,
          tokenVersion: session.tokenVersion, expiresAt: session.expiresAt, controlled: new Set<number>(),
          commandSession, commandGeneration: generation,
        } });
        return ok ? undefined : new Response("Upgrade failed", { status: 400, headers: sec });
      } catch (error) {
        const status = error instanceof CommandAuthorityError ? error.status : 503;
        return new Response("Command access unavailable", { status: status === 404 ? 403 : status, headers: sec });
      }
    }
    user = await getUser(session.userId);
    if (!user || !verifyTokenVersion(user, session.tokenVersion)) {
      return new Response("Unauthorized", { status: 401, headers: sec });
    }
    const role = docId ? await roleFor(docId, user.id) : null;
    const deleted = await db.get<{ deleted_at: number | null; content_format: string }>(
      "SELECT deleted_at, content_format FROM documents WHERE id = $1",
      [docId]
    );
    if (!role || !deleted || deleted.deleted_at) return new Response("Forbidden", { status: 403, headers: sec });
    if (deleted.content_format !== LEGACY_DOCUMENT_FORMAT) {
      return new Response("Command authority required", { status: 409, headers: sec });
    }

    // Load the CRDT room before upgrading so the first sync message is never lost.
    let room: Awaited<ReturnType<typeof getRoom>>;
    try { room = await getRoom(docId); }
    catch (error) {
      if (error instanceof CommandAuthorityError) return new Response(error.message, { status: error.status, headers: sec });
      throw error;
    }
    releaseIdleRoom(docId);
    // Re-read after the asynchronous load. Never let a ticket inherit a new generation.
    const currentUser = await getUser(session.userId);
    const currentRole = await roleFor(docId, session.userId);
    const currentDoc = await db.get<{ deleted_at: number | null; content_format: string }>(
      "SELECT deleted_at, content_format FROM documents WHERE id = $1", [docId]);
    if (!sessionFresh(session) || !verifyTokenVersion(currentUser, session.tokenVersion)) {
      return new Response("Unauthorized", { status: 401, headers: sec });
    }
    if (!currentRole || !currentDoc || currentDoc.deleted_at) return new Response("Forbidden", { status: 403, headers: sec });
    if (currentDoc.content_format !== LEGACY_DOCUMENT_FORMAT) return new Response("Command authority required", { status: 409, headers: sec });
    const codeHandshake = room.category === "code" ? {
      supported: url.searchParams.get("codeFormat") === String(CODE_FORMAT),
      ready: false,
    } : undefined;

    if (shutdown.reason) return new Response("Server restarting", { status: 503, headers: sec });

    const ok = srv.upgrade(req, {
      data: {
        docId,
        userId: user.id,
        userName: user.name,
        role: currentRole,
        tokenVersion: session.tokenVersion,
        expiresAt: session.expiresAt,
        controlled: new Set<number>(),
        codeHandshake,
      },
    });
    return ok ? undefined : new Response("Upgrade failed", { status: 400, headers: sec });
  }

  if (url.pathname === "/health" || url.pathname === "/api/health")
    return new Response("ok", { headers: { ...corsHeaders(req), ...sec, "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });

  if (url.pathname.startsWith("/api/")) return handleApi(req, url, srv.requestIP(req)?.address);
  return new Response("Coherence sync server", { status: 200, headers: sec });
}

const server = Bun.serve<ServerSocketData>({
  port: PORT,
  ...(authorityPreview?.local ? { hostname: "127.0.0.1" } : {}),
  fetch(req, srv) {
    if (shutdown.reason) {
      // The retired instance retains only liveness until Render removes it. The replacement
      // never binds its listener until it owns the lock and has initialized the database.
      if (retired && new URL(req.url).pathname === "/health") return new Response("retired");
      return new Response("Server restarting. Please retry shortly.", {
        status: 503, headers: { ...corsHeaders(req), ...securityHeaders(), "Retry-After": "2" },
      });
    }
    return shutdown.track(handleRequest(req, srv));
  },
  websocket: {
    maxPayloadLength: MAX_SYNC_FRAME_BYTES,
    backpressureLimit: MAX_SYNC_FRAME_BYTES,
    closeOnBackpressureLimit: true,
    idleTimeout: 60,
    sendPings: true,
    open: (ws) => {
      if (shutdown.reason) ws.close(1012, "server restarting");
      else if (ws.data.commandSession) void shutdown.track(openCommandSocket(ws)).catch(() => ws.close(1011, "Socket setup failed"));
      else if (ws.data.codeHandshake?.supported === false) ws.close(CODE_FORMAT_CLOSE, "Update required for code workspaces");
      else void shutdown.track(onOpen(ws)).catch(() => ws.close(1011, "Socket setup failed"));
    },
    message: (ws, data) => {
      if (shutdown.reason) return;
      if (ws.data.commandSession) {
        const work = commandSocketMessage(ws, data, runSocketCommand);
        if (work) void shutdown.track(work).catch(() => ws.close(1011, "Command delivery failed"));
      } else onMessage(ws, data);
    },
    close: (ws) => { if (ws.data.commandSession) closeCommandSocket(ws); else onClose(ws); },
  },
});

console.log(`Coherence server listening on http://localhost:${server.port}`);

// Periodically re-check live sockets so revoked collaborators, deleted documents and ended
// sessions cannot stay connected (covers changes the immediate kicks could not see).
const REVALIDATE_MS = Number(process.env.WS_REVALIDATE_MS) > 0 ? Number(process.env.WS_REVALIDATE_MS) : 30_000;
setInterval(() => {
  if (!shutdown.reason) shutdown.track(revalidateConnections()).catch((err) => console.error("[ws] revalidation failed:", err));
  if (!shutdown.reason && experimentalAuthorityEnabled) void shutdown.track(revalidateCommandSockets());
}, REVALIDATE_MS).unref();

shutdown.register((reason) => {
  void (async () => {
    // Lost ownership cannot safely flush an old in-memory snapshot over the new leader's data.
    if (reason === "lock-lost") {
      void server.stop(true);
      process.exit(1);
    }
    const deadline = setTimeout(() => {
      console.error("[shutdown] Drain exceeded 25 seconds; stopping with the lock still held.");
      process.exit(1);
    }, 25_000);
    deadline.unref();
    closeAllConnections();
    closeCommandSockets();
    // Requests already accepted may still write or finish opening a socket. No new work is admitted.
    await shutdown.finishWork();
    closeAllConnections();
    closeCommandSockets();
    const failed = await flushAll();
    if (failed.length) throw new Error(`could not save ${failed.length} document(s): ${failed.join(", ")}`);
    disposeAllRooms();
    await closeDatabase();
    clearTimeout(deadline);
    console.log("[shutdown] Changes saved; database lock released.");
    if (reason === "handoff" && process.env.RENDER_SERVICE_ID && !stopRequested) {
      // Exiting here can make Render restart the old deployment and request ownership again.
      // Keep this process inert until Render switches traffic and sends SIGTERM instead.
      retired = true;
      console.log("[deploy] Old instance retired; waiting for Render to stop it.");
      // If the replacement fails, allow Render to recover rather than remaining retired forever.
      setTimeout(() => process.exit(0), 15 * 60_000).unref();
      return;
    }
    await server.stop();
    process.exit(0);
  })().catch((error) => {
    console.error("[shutdown] drain failed:", error);
    process.exit(1);
  });
});
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => {
  stopRequested = true;
  if (retired) {
    void server.stop(true);
    process.exit(0);
  }
  shutdown.request("signal");
});
