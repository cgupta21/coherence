import type { NextConfig } from "next";
import { resolve } from "node:path";
import { contentSecurityPolicy } from "./security/csp";

const isProd = process.env.NODE_ENV === "production";
const apiProxyTarget = (process.env.API_PROXY_TARGET || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(/\/$/, "");
const apiOrigin = new URL(process.env.NEXT_PUBLIC_API_URL || apiProxyTarget).origin;
const wsOrigin = (
  process.env.NEXT_PUBLIC_WS_URL
    ? new URL(process.env.NEXT_PUBLIC_WS_URL).origin
    : apiOrigin.replace(/^http/, "ws")
).replace(/\/$/, "");

const nextConfig: NextConfig = {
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
          ...(isProd && process.env.CSP_ROLLOUT_MODE !== "report-only"
            ? [{ key: "X-Coherence-CSP", value: "1" }] : []),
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
              legacy: isProd && process.env.CSP_ROLLOUT_MODE === "report-only" }),
          },
          ...(isProd && (process.env.CSP_ROLLOUT_MODE === "report-only" || process.env.CSP_EVALUATE_INLINE === "1") ? [{
            key: "Content-Security-Policy-Report-Only",
            value: contentSecurityPolicy({ production: true, apiOrigin, wsOrigin,
              inlineScripts: process.env.CSP_EVALUATE_INLINE !== "1" }),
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

export default nextConfig;
