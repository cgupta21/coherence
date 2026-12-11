import type { NextConfig } from "next";
import { resolve } from "node:path";
import { contentSecurityPolicy } from "./security/csp";
import { loadBuildPolicy } from "./security/build-policy";
import { authorityPreviewBuild, authorityProductionBuild } from "./security/authority-preview";

const isProd = process.env.NODE_ENV === "production";
const apiProxyTarget = (process.env.API_PROXY_TARGET || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");
const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL || apiProxyTarget).origin;
const wsOrigin = (
  process.env.NEXT_PUBLIC_WS_URL
    ? new URL(process.env.NEXT_PUBLIC_WS_URL).origin
    : apiOrigin.replace(/^http/, "ws")
).replace(/\/$/, "");

export default function configure(phase: string): NextConfig {
  const buildPolicy = loadBuildPolicy(phase, __dirname);
  const collecting = buildPolicy?.state === "collecting";
  const reportHashes = process.env.COHERENCE_CSP_STAGE === "report";
  const preview = authorityPreviewBuild(process.env, apiProxyTarget);
  const production = authorityProductionBuild(process.env, apiProxyTarget);
  if (isProd && process.env.CSP_ROLLOUT_MODE === "report-only") throw new Error("The legacy unsafe-eval rollout mode is retired");
  const nextConfig: NextConfig = {
    env: {
      NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_APPROVAL: preview.approval,
      NEXT_PUBLIC_COHERENCE_AUTHORITY_PREVIEW_ORIGIN: preview.origin,
      NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_APPROVAL: production.approval,
      NEXT_PUBLIC_COHERENCE_AUTHORITY_PRODUCTION_ORIGIN: production.origin,
    },
    ...(buildPolicy ? { generateBuildId: async () => buildPolicy.buildId } : {}),
    // Development route compilation can recreate Webpack's SSR module cache.
    // Keep Yjs constructors in Node's process-wide module cache for SSR.
    ...(!isProd ? { serverExternalPackages: ["yjs"] } : {}),
    outputFileTracingIncludes: { "/*": ["./security/.generated/csp-policy.json", "./security/.generated/csp-verification.json"] },
    cacheComponents: true,
    partialPrefetching: true,
    reactCompiler: true,
    turbopack: {
      root: resolve(__dirname, ".."),
      // Use JSZip's declared browser entry. The Node stream path pulls Next's util
      // shim, whose generator-function feature probe attempts dynamic evaluation.
      resolveAlias: { jszip: { browser: "jszip/dist/jszip.min.js" } },
      rules: {
        "*.css": {
          loaders: ["@tailwindcss/turbopack"],
          as: "*.css",
        },
      },
    },
    webpack(config, { dev, isServer, webpack }) {
      if (dev && !isServer) {
        // Match PptxGenJS's browser map for Node imports in its server-only branches.
        config.plugins.push(new webpack.IgnorePlugin({
          resourceRegExp: /^node:(?:fs|https)$/,
          contextRegExp: /[\\/]pptxgenjs[\\/]dist$/,
        }));
      }
      return config;
    },
    experimental: {
      agentUpgrade: "security",
    },
    async rewrites() {
      return [
        {
          source: "/api/:path*",
          destination: `${apiProxyTarget}/api/:path*`,
        },
      ];
    },
    async headers() {
      return [
        ...["/", "/app", "/login", "/signup", "/profile"].map((source) => ({
          source,
          headers: [{ key: "X-Coherence-Public-Shell", value: "1" }],
        })),
        {
          source: "/sw.js",
          headers: [{ key: "Cache-Control", value: "no-cache" }],
        },
        {
          source: "/:path*",
          headers: [
            ...(isProd && !collecting && !reportHashes
              ? [{ key: "X-Coherence-CSP", value: "2" }] : []),
            {
              key: "X-Content-Type-Options",
              value: "nosniff",
            },
            {
              key: "Referrer-Policy",
              value: "strict-origin-when-cross-origin",
            },
            {
              key: "X-Frame-Options",
              value: "DENY",
            },
            {
              key: "Content-Security-Policy",
              value: contentSecurityPolicy({ production: isProd, apiOrigin, wsOrigin,
                scriptHashes: !collecting && !reportHashes ? buildPolicy?.scriptHashes : undefined }),
            },
            ...(isProd && (reportHashes || process.env.CSP_EVALUATE_INLINE === "1" || process.env.CSP_EVALUATE_STYLES === "1") ? [{
              key: "Content-Security-Policy-Report-Only",
              value: contentSecurityPolicy({ production: true, apiOrigin, wsOrigin,
                scriptHashes: reportHashes ? buildPolicy?.scriptHashes : undefined,
                inlineScripts: process.env.CSP_EVALUATE_INLINE !== "1",
                inlineStyles: process.env.CSP_EVALUATE_STYLES !== "1" }),
            }] : []),
            ...(isProd
              ? [
                  {
                    key: "Strict-Transport-Security",
                    value: "max-age=31536000; includeSubDomains",
                  },
                ]
              : []),
          ],
        },
      ];
    },
  };

  return nextConfig;
}
