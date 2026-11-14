const isProd = process.env.NODE_ENV === "production";

export const API_URL = (
  process.env.NEXT_PUBLIC_API_URL !== undefined
    ? process.env.NEXT_PUBLIC_API_URL
    : isProd
    ? ""
    : "http://localhost:4000"
).replace(/\/$/, "");

export const WS_URL = (
  process.env.NEXT_PUBLIC_WS_URL ||
  (process.env.NEXT_PUBLIC_API_URL
    ? process.env.NEXT_PUBLIC_API_URL.replace(/^http/, "ws").replace(/\/$/, "") + "/ws"
    : isProd
    ? (typeof window !== "undefined" ? window.location.origin.replace(/^http/, "ws") + "/ws" : "ws://localhost:4000/ws")
    : "ws://localhost:4000/ws")
);

