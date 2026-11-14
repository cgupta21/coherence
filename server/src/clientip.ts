import { isIP } from "node:net";

/**
 * Client IP resolution.
 *
 * The rate limiter must key on an address an attacker cannot choose. So:
 *  - the real TCP peer address (from the runtime) is the default identity;
 *  - X-Forwarded-For is believed ONLY when that peer is a configured trusted proxy
 *    (TRUSTED_PROXIES, exact IPs or IPv4/IPv6 CIDRs), and even then we walk the header from
 *    the right, skipping other trusted proxies, and take the first untrusted hop. Entries to the
 *    left of it are client-supplied and ignored.
 *  - if the runtime cannot report a peer, we fall back to a single shared "unknown" bucket
 *    (fail closed) instead of trusting a header.
 */

/** Strip IPv4-mapped IPv6 prefix, brackets and zone ids; lowercase. Returns null if not an IP. */
export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let ip = raw.trim().replace(/^\[|\]$/g, "").replace(/%.+$/, "").toLowerCase();
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) ip = mapped[1];
  return isIP(ip) ? ip : null;
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
}

function ipv6ToBigInt(ip: string): bigint | null {
  let s = ip;
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const n = ipv4ToInt(v4[1]);
    s = s.replace(v4[1], `${((n >>> 16) & 0xffff).toString(16)}:${(n & 0xffff).toString(16)}`);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  let out = 0n;
  for (const g of groups) out = (out << 16n) | BigInt(parseInt(g || "0", 16));
  return out;
}

type Matcher = (ip: string) => boolean;

function buildMatcher(entry: string): Matcher | null {
  const [addrRaw, bitsRaw] = entry.split("/");
  const addr = normalizeIp(addrRaw);
  if (!addr) return null;
  const family = isIP(addr);
  if (bitsRaw === undefined) return (ip) => ip === addr;
  const bits = Number(bitsRaw);
  if (!Number.isInteger(bits) || bits < 0 || bits > (family === 4 ? 32 : 128)) return null;
  if (family === 4) {
    const base = ipv4ToInt(addr);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (ip) => isIP(ip) === 4 && (ipv4ToInt(ip) & mask) >>> 0 === (base & mask) >>> 0;
  }
  const base = ipv6ToBigInt(addr);
  if (base === null) return null;
  const mask = bits === 0 ? 0n : ((1n << 128n) - 1n) ^ ((1n << BigInt(128 - bits)) - 1n);
  return (ip) => {
    if (isIP(ip) !== 6) return false;
    const n = ipv6ToBigInt(ip);
    return n !== null && (n & mask) === (base & mask);
  };
}

export interface TrustedProxies {
  isTrusted(ip: string): boolean;
  readonly size: number;
}

/** Parse a comma-separated TRUSTED_PROXIES value. Invalid entries are reported via onInvalid and ignored. */
export function parseTrustedProxies(raw: string | undefined, onInvalid?: (entry: string) => void): TrustedProxies {
  const matchers: Matcher[] = [];
  for (const entry of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = buildMatcher(entry);
    if (m) matchers.push(m);
    else onInvalid?.(entry);
  }
  return { isTrusted: (ip) => matchers.some((m) => m(ip)), size: matchers.length };
}

export const UNKNOWN_IP = "unknown";

let debugLogCount = 0;
const MAX_DEBUG_LOGS = 10;

export function resetDebugLogCountForTesting() {
  debugLogCount = 0;
}

export function resolveClientIp(
  peerIp: string | null | undefined,
  forwardedFor: string | null | undefined,
  trusted: TrustedProxies
): string {
  const peer = normalizeIp(peerIp);
  const resolved = (() => {
    if (!peer) return UNKNOWN_IP; // cannot verify who is connected: fail closed, never trust headers
    if (!trusted.size || !trusted.isTrusted(peer) || !forwardedFor) return peer;

    const hops = forwardedFor.split(",").map((h) => normalizeIp(h));
    // Walk right-to-left: each trusted hop vouches for the address to its left.
    for (let i = hops.length - 1; i >= 0; i--) {
      const hop = hops[i];
      if (!hop) return peer; // malformed header: do not guess
      if (!trusted.isTrusted(hop)) return hop;
    }
    return peer; // every hop was a trusted proxy
  })();

  if (process.env.DEBUG_CLIENT_IP === "true" && debugLogCount < MAX_DEBUG_LOGS) {
    debugLogCount++;
    console.log(
      `[clientip debug ${debugLogCount}/${MAX_DEBUG_LOGS}] peerIp: "${peerIp}", X-Forwarded-For: "${forwardedFor}" -> resolved: "${resolved}"`
    );
  }

  return resolved;
}
