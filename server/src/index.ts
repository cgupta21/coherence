import { handleApi, corsHeaders, securityHeaders, ORIGIN } from "./api";
import { getUser, parseCookies, roleFor, verifyToken, verifyTokenVersion } from "./auth";
import { db } from "./db";
import { flushAll, getRoom, onClose, onMessage, onOpen, revalidateConnections, type ConnData } from "./sync";

const PORT = Number(process.env.PORT ?? 4000);

const server = Bun.serve<ConnData>({
  port: PORT,
  async fetch(req, srv) {
    const url = new URL(req.url);
    const sec = securityHeaders();

    if (url.pathname === "/ws") {
      // --- Authentication ---------------------------------------------------------------
      // Browsers authenticate with the HttpOnly session cookie, which they attach to the
      // handshake automatically. Scripts and tests may send "Authorization: Bearer <jwt>" on the
      // handshake. A token in the URL is NOT accepted: URLs end up in logs, history and referrers.
      const authHeader = req.headers.get("authorization") ?? "";
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
      const cookieToken = parseCookies(req.headers.get("cookie"))["coherence_token"] || null;
      const credential = bearer || cookieToken;
      const usedCookie = !bearer && !!cookieToken;

      // --- Origin check (cross-site WebSocket hijacking) ----------------------------------
      // A cookie is sent no matter which site opened the socket, so a cookie-authenticated
      // connection MUST carry an Origin header that matches our front end. Browsers always send
      // one; a missing Origin with a cookie is refused. A bearer-header client carries its own
      // credential (nothing ambient to abuse), but if it does send an Origin it must match.
      const wsOrigin = req.headers.get("origin");
      if ((usedCookie && wsOrigin !== ORIGIN) || (wsOrigin && wsOrigin !== ORIGIN)) {
        return new Response("Forbidden", { status: 403, headers: sec });
      }

      const tokenPayload = verifyToken(credential);
      const user = tokenPayload.userId ? await getUser(tokenPayload.userId) : null;
      if (!user || !verifyTokenVersion(user, tokenPayload.tokenVersion)) {
        return new Response("Unauthorized", { status: 401, headers: sec });
      }

      // --- Authorisation: before the room is loaded or the socket upgraded ------------------
      const docId = url.searchParams.get("doc") ?? "";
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
