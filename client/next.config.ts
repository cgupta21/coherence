import type { NextConfig } from "next";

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
      {
        source: "/:path*",
        headers: [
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
            value: [
              "default-src 'self'",
              `script-src 'self' 'unsafe-inline' 'unsafe-eval'`,
              `style-src 'self' 'unsafe-inline'`,
              // Uploaded media is served by the API origin; avatars / pasted pictures can be any https URL.
              `img-src 'self' data: blob: ${apiOrigin} https:`,
              `connect-src 'self' ${apiOrigin} ${wsOrigin}`,
              `media-src 'self' blob: ${apiOrigin} https:`,
              `frame-src 'self' blob: ${apiOrigin}`,
              `worker-src 'self' blob:`,
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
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
