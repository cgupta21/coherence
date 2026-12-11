import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { AuthorityError, readFence, type OfflineDraft, type RichFixtureAuthority } from "./authority";

const maximumBody = 2 * 1024 * 1024;
const statuses: Record<string, number> = {
  "unknown-writer": 403, "invalid-command": 400, "request-limit": 413, "history-limit": 413,
  "request-collision": 409, "generation-mismatch": 409, "stale-revision": 409,
  "invalid-frontier": 409, "frontier-incomplete": 409, "unattached": 409,
  "undo-horizon": 409, "empty-history": 409,
  "snapshot-not-found": 404, "snapshot-integrity": 409,
};

function reply(response: ServerResponse, status: number, body: unknown) {
  if (response.destroyed) return;
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

async function read(request: IncomingMessage): Promise<Record<string, unknown>> {
  const declared = Number(request.headers["content-length"]);
  if (declared > maximumBody) throw new AuthorityError("request-limit", "The fixture request is too large");
  if (!request.headers["content-type"]?.startsWith("application/json")) {
    throw new AuthorityError("invalid-command", "Expected JSON");
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const buffer of request) {
    size += buffer.length;
    if (size > maximumBody) throw new AuthorityError("request-limit", "The fixture request is too large");
    chunks.push(buffer);
  }
  let payload: unknown;
  try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new AuthorityError("invalid-command", "Malformed JSON"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new AuthorityError("invalid-command", "Expected a JSON object");
  }
  return payload as Record<string, unknown>;
}

function recoveryDraft(value: Record<string, unknown>): OfflineDraft {
  const { document, base, update, pending } = value;
  if (typeof document !== "string" || typeof update !== "string" || !Array.isArray(pending)) {
    throw new AuthorityError("invalid-command", "Expected a complete offline draft and pending queue");
  }
  readFence(base);
  return value as OfflineDraft;
}

/** A capability-gated synthetic service with no proxy or stock WebSocket endpoint. */
export async function serveRichFixtureAuthority(
  authority: RichFixtureAuthority, operator: string, writerCapabilities: ReadonlyMap<string, string>,
  browserBundle?: Uint8Array,
) {
  if (!operator || writerCapabilities.has(operator) || [...writerCapabilities.keys()].some(token => !token)) {
    throw new Error("Distinct capabilities are required for fixture writers and the operator");
  }
  const server = createServer(async (request, response) => {
    if (browserBundle && request.method === "GET" && (request.url === "/app" || request.url === "/editor.js")) {
      const script = request.url === "/editor.js";
      response.writeHead(200, {
        "Content-Type": script ? "text/javascript" : "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Cache-Control": "no-store",
      });
      response.end(script ? browserBundle : '<!doctype html><meta charset="utf-8"><title>SC-04B command fixture</title>' +
        '<main><div id="status" role="status"></div><p id="warning" role="alert"></p>' +
        '<button id="refresh">Refresh checkpoint</button><button id="retry" disabled>Retry original edit</button>' +
        '<button id="acknowledge" disabled>Acknowledge checkpoint and close undo</button>' +
        '<button id="recovery" disabled>Download recovery</button>' +
        '<button id="archive" disabled>Archive draft and resume</button>' +
        '<button id="removed-content" hidden>Download removed content for review</button><div id="editor"></div></main>' +
        '<script src="/editor.js" type="module"></script>');
      return;
    }
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    const writer = writerCapabilities.get(token);
    if (!writer && token !== operator) {
      reply(response, 401, { code: "fixture-authentication" });
      return;
    }
    const route = request.method + " " + request.url;
    try {
      if (["POST /seal", "POST /snapshots/capture", "POST /snapshots/restore"].includes(route)) {
        if (token !== operator) { reply(response, 403, { code: "operator-only" }); return; }
        const { base, revoke, id, name } = await read(request);
        if (route === "POST /snapshots/capture") {
          if (typeof name !== "string") throw new AuthorityError("invalid-command", "Expected a snapshot name");
          reply(response, 200, authority.captureSnapshot(readFence(base), name));
          return;
        }
        const revoked = route === "POST /snapshots/restore" && revoke === undefined ? [] : revoke;
        if (!Array.isArray(revoked) || revoked.some(writer => typeof writer !== "string")) {
          throw new AuthorityError("invalid-command", "Expected a list of revoked writer identities");
        }
        if (route === "POST /snapshots/restore") {
          if (typeof id !== "string") throw new AuthorityError("invalid-command", "Expected a snapshot ID");
          reply(response, 200, authority.restoreSnapshot(readFence(base), id, revoked));
          return;
        }
        reply(response, 200, authority.seal(readFence(base), revoked));
        return;
      }
      if (!writer) { reply(response, 403, { code: "writer-only" }); return; }
      const historyId = /^GET \/snapshots\/([a-zA-Z0-9-]+)$/.exec(route)?.[1];
      if (historyId) {
        reply(response, 200, authority.historical(writer, historyId));
        return;
      }
      switch (route) {
        case "GET /document":
          reply(response, 200, authority.projectedDocument(writer));
          break;
        case "GET /snapshots":
          reply(response, 200, authority.history(writer));
          break;
        case "GET /checkpoint":
          reply(response, 200, authority.view(writer));
          break;
        case "POST /attach":
          reply(response, 200, { ...authority.attach(writer), writer });
          break;
        case "POST /submit":
          reply(response, 200, authority.submit(writer, await read(request)));
          break;
        case "POST /acknowledge": {
          const { base, pending, undoThrough } = await read(request);
          if (typeof pending !== "number" || typeof undoThrough !== "number") {
            throw new AuthorityError("invalid-command", "Expected a pending count and undo horizon");
          }
          reply(response, 200, authority.acknowledge(writer, readFence(base), pending, undoThrough));
          break;
        }
        case "POST /recovery":
          reply(response, 200, authority.recovery(writer, recoveryDraft(await read(request))));
          break;
        default:
          reply(response, 404, { code: "no-route" });
      }
    } catch (error) {
      if (error instanceof AuthorityError) reply(response, statuses[error.code] ?? 400, { code: error.code, message: error.message });
      else reply(response, 500, { code: "fixture-error" });
    }
  });
  await new Promise<void>((ready, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => { server.off("error", fail); ready(); });
  });
  const listening = server.address();
  if (!listening || typeof listening === "string") throw new Error("Authority fixture failed to bind loopback");
  return {
    url: `http://127.0.0.1:${listening.port}`,
    close: () => new Promise<void>((done, fail) => {
      server.close(error => error ? fail(error) : done());
      server.closeAllConnections();
    }),
  };
}
