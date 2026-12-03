import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { JSDOM } from "jsdom";

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("base64");

/** Anonymous generated HTML only. Keep hashes and classifications, never script contents. */
export function inventoryHtml(html: string) {
  const dom = new JSDOM(html);
  try {
    const document = dom.window.document;
    return {
      inlineScripts: [...document.querySelectorAll("script:not([src])")].map(script => {
        const text = script.textContent || "";
        return { sha256: sha256(text), bytes: Buffer.byteLength(text), type: script.getAttribute("type") || "classic",
          purpose: text.includes("self.__next_f") ? "Next Flight bootstrap/state" :
            /\$R[BCS]|requestAnimationFrame/.test(text) ? "React rendering/recovery bootstrap" : "framework bootstrap; inspect generated source locally" };
      }),
      externalScripts: [...document.querySelectorAll("script[src]")].map(script => new URL(script.getAttribute("src")!, "http://localhost").pathname),
      inlineStyles: [...document.querySelectorAll("style")].map(style => ({ sha256: sha256(style.textContent || ""), bytes: Buffer.byteLength(style.textContent || "") })),
      styleAttributes: document.querySelectorAll("[style]").length,
    };
  } finally { dom.window.close(); }
}

export function inventoryBuild(build: string) {
  const pages: { file: string; inventory: ReturnType<typeof inventoryHtml> }[] = [];
  let bytes = 0;
  function walk(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else { bytes += statSync(file).size; if (entry.name.endsWith(".html")) pages.push({ file: relative(build, file).replaceAll("\\", "/"), inventory: inventoryHtml(readFileSync(file, "utf8")) }); }
    }
  }
  for (const directory of ["app", "pages"]) walk(join(build, "server", directory));
  const prerender = JSON.parse(readFileSync(join(build, "prerender-manifest.json"), "utf8"));
  const routes = Object.entries(prerender.routes).map(([route, info]) => ({ route, ...(info as { compute?: string; renderingMode?: string }) }));
  return { buildId: readFileSync(join(build, "BUILD_ID"), "utf8").trim(), appAndPagesOutputBytes: bytes, routes: routes.map(({ route, compute, renderingMode }) => ({ route, compute, renderingMode })), pages };
}
