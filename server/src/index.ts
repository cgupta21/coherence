import { handleApi, corsHeaders, securityHeaders, ORIGIN } from "./api";
import { getUser, parseCookies, roleFor, verifyToken, verifyTokenVersion, type UserRow } from "./auth";
import { db } from "./db";
import { flushAll, getRoom, onClose, onMessage, onOpen, revalidateConnections, type ConnData } from "./sync";
import { consumeWsTicket } from "./ticket";

const PORT = Number(process.env.PORT ?? 4000);

const server = Bun.serve<ConnData>({
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const sec = securityHeaders();

    if (url.pathname === "/ws") {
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
      if (ticketParam) {
        // Ticket is single-use, 60s max, and bound to the user id and document id.
        const ticketUserId = consumeWsTicket(ticketParam, docId);
        if (!ticketUserId) {
          return new Response("Unauthorized", { status: 401, headers: sec });
        }
        user = await getUser(ticketUserId);
        if (!user) {
          return new Response("Unauthorized", { status: 401, headers: sec });
        }
      } else {
        const credential = bearer || cookieToken;
        const tokenPayload = verifyToken(credential);
        user = tokenPayload.userId ? await getUser(tokenPayload.userId) : null;
        if (!user || !verifyTokenVersion(user, tokenPayload.tokenVersion)) {
          return new Response("Unauthorized", { status: 401, headers: sec });
        }
      }

      // --- Authorisation: before the room is loaded or the socket upgraded ------------------
      const role = docId ? await roleFor(docId, user.id) : null;
      const deleted = await db.get<{ deleted_at: number | null }>(
        "SELECT deleted_at FROM documents WHERE id = $1",
        [docId]
      );
      if (!role || !deleted || deleted.deleted_at) return new Response("Forbidden", { status: 403, headers: sec });

      // Load the CRDT room before upgrading so the first sync message is never lost.
      await getRoom(docId);

      const ok = srv.upgrade(req, {
        data: {
          docId,
          userId: user.id,
          userName: user.name,
          role,
          tokenVersion: user.token_version,
          controlled: new Set<number>(),
        },
      });
      return ok ? undefined : new Response("Upgrade failed", { status: 400, headers: sec });
    }

    if (url.pathname === "/health")
      return new Response("ok", { headers: { ...corsHeaders(req), ...sec } });

    if (url.pathname.startsWith("/api/")) return handleApi(req, url, srv.requestIP(req)?.address);
    return new Response("Coherence sync server", { status: 200, headers: sec });
  },
  websocket: {
    maxPayloadLength: 16 * 1024 * 1024,
    sendPings: true,
    open: (ws) => {
      void onOpen(ws);
    },
    message: onMessage,
    close: onClose,
  },
});

console.log(`Coherence server listening on http://localhost:${server.port}`);

// Periodically re-check live sockets so revoked collaborators, deleted documents and ended
// sessions cannot stay connected (covers changes the immediate kicks could not see).
const REVALIDATE_MS = Number(process.env.WS_REVALIDATE_MS) > 0 ? Number(process.env.WS_REVALIDATE_MS) : 30_000;
setInterval(() => {
  revalidateConnections().catch((err) => console.error("[ws] revalidation failed:", err));
}, REVALIDATE_MS).unref();

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    flushAll()
      .then((failed) => {
        if (failed.length) {
          console.error(`[shutdown] could not save ${failed.length} document(s): ${failed.join(", ")}`);
          process.exit(1);
        }
        process.exit(0);
      })
      .catch((err) => {
        console.error("[shutdown] flush failed:", err);
        process.exit(1);
      });
  });
}
