/** Static-shell-compatible policy. Request nonces would invalidate offline HTML. */
export function contentSecurityPolicy(options: { production: boolean; apiOrigin: string; wsOrigin: string; inlineScripts?: boolean; legacy?: boolean }) {
  const { production, apiOrigin, wsOrigin, legacy = false, inlineScripts = true } = options;
  return [
    "default-src 'self'",
    `script-src 'self'${inlineScripts ? " 'unsafe-inline'" : ""}${!production || legacy ? " 'unsafe-eval'" : ""}`,
    ...(!legacy ? ["script-src-attr 'none'"] : []),
    "style-src 'self' 'unsafe-inline'",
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
