import { createServer, request } from "node:http";

const html = '<!doctype html><meta charset="utf-8"><title>SC-03 synthetic editor</title>' +
  '<link rel="stylesheet" href="/__sc03.css"><nav id="fixtures"></nav><main>' +
  '<div id="connection" role="status"></div><div id="presence"></div>' +
  '<button id="undo" title="Undo (Ctrl+Z)">Undo</button><button id="redo" title="Redo (Ctrl+Y)">Redo</button>' +
  '<p id="warning" role="alert"></p><div id="editor"></div></main><script type="module" src="/__sc03.js"></script>';

const css = "body{font:16px sans-serif;display:grid;grid-template-columns:400px 1fr;gap:20px;padding:20px}" +
  "nav button{display:block;width:100%;text-align:left}h2{font-size:14px}.tiptap{min-height:280px;outline:1px solid #aaa;padding:16px}" +
  ".tiptap{white-space:pre-wrap;overflow-wrap:break-word}.tiptap p{margin:0 0 8px}" +
  ".tiptap ul[data-type='taskList']{list-style:none;padding-left:16px}.tiptap li[data-type='taskItem']{display:flex;gap:8px;align-items:flex-start}" +
  ".sc03-peer-selection{background:#ebd4b5}.sc03-peer-caret{border-left:2px solid #795436;pointer-events:none}#warning{color:#a00}";

export async function serveFixture(
  bundle: Buffer,
  capability: string,
  frontendPort: number,
  backendPort: number,
  options?: { allowInlineStyle?: boolean },
) {
  const server = createServer((incoming, outgoing) => {
    if (incoming.headers["x-sc03-fixture"] !== capability) {
      outgoing.writeHead(404).end();
      return;
    }
    const url = new URL(incoming.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const proxy = request({
        hostname: "127.0.0.1", port: backendPort, method: incoming.method,
        path: url.pathname + url.search, headers: incoming.headers,
      }, response => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      });
      proxy.on("error", () => outgoing.writeHead(502).end());
      outgoing.on("close", () => proxy.destroy());
      incoming.pipe(proxy);
      return;
    }
    const files: Record<string, [string, string | Buffer]> = {
      "/app": ["text/html; charset=utf-8", html],
      "/__sc03.js": ["text/javascript", bundle],
      "/__sc03.css": ["text/css", css],
    };
    const file = files[url.pathname];
    if (!file) { outgoing.writeHead(404).end(); return; }
    const styleSrc = options?.allowInlineStyle ? "'self' 'unsafe-inline'" : "'self'";
    const mediaSrc = options?.allowInlineStyle ? "img-src 'self'; media-src 'self'; " : "";
    const policy = "default-src 'none'; script-src 'self'; " + mediaSrc + "style-src " + styleSrc + "; connect-src 'self' ws://localhost:" +
      backendPort + "; base-uri 'none'; frame-ancestors 'none'";
    outgoing.writeHead(200, {
      "Content-Type": file[0], "Content-Security-Policy": policy, "Cache-Control": "no-store",
    }).end(file[1]);
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(frontendPort, "127.0.0.1", () => { server.off("error", fail); ok(); });
  });
  return async () => {
    server.closeAllConnections();
    await new Promise<void>((ok, fail) => server.close(error => error ? fail(error) : ok()));
  };
}
