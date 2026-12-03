/** Static-shell-compatible policy. Build hashes authorize exact framework script text. */
export function contentSecurityPolicy(options: { production: boolean; apiOrigin: string; wsOrigin: string; scriptHashes?: string[]; inlineScripts?: boolean; inlineStyles?: boolean; legacy?: boolean }) {
  const { production, apiOrigin, wsOrigin, scriptHashes, legacy = false, inlineScripts = true, inlineStyles = true } = options;
  return [
    "default-src 'self'",
    `script-src 'self'${scriptHashes ? scriptHashes.map(hash => ` 'sha256-${hash}'`).join("") : inlineScripts ? " 'unsafe-inline'" : ""}${!production || legacy ? " 'unsafe-eval'" : ""}`,
    ...(!legacy ? ["script-src-attr 'none'"] : []),
    "style-src 'self' 'unsafe-inline'",
    ...(!inlineStyles ? ["style-src-elem 'self'", "style-src-attr 'none'"] : []),
    `img-src 'self' data: blob: ${apiOrigin} https:`,
    `connect-src 'self' ${apiOrigin} ${wsOrigin}`,
    `media-src 'self' blob: ${apiOrigin} https:`,
    `frame-src 'self' blob: ${apiOrigin}`,
    // No production blob/eval workers are needed by the five editors or exporters.
    `worker-src 'self'${!production || legacy ? " blob:" : ""}`,
    ...(!legacy ? ["object-src 'none'", "font-src 'self'", "manifest-src 'self'"] : []),
    "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
  ].join("; ");
}
