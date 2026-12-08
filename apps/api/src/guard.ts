import dns from "node:dns/promises";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import { config } from "./config.js";

// ---------------------------------------------------------------- who is asking

/** Client IP; proxy headers are only trusted with TRUST_PROXY=true. */
export function clientIp(req: IncomingMessage): string {
  if (config.trustProxy) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf) return cf.trim();
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff) return xff.split(",")[0].trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

const CLIENT_ID = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Who owns a job: the web app's random per-browser id (`X-VPD-Client` header, or `?client=` for EventSource),
 * falling back to the IP for plain cobalt clients. Only used to scope what each visitor can *see*; limits use the IP.
 */
export function clientOwner(req: IncomingMessage, url?: URL): string {
  const id = req.headers["x-vpd-client"] ?? url?.searchParams.get("client") ?? "";
  return typeof id === "string" && CLIENT_ID.test(id) ? `c:${id}` : `ip:${clientIp(req)}`;
}

// ---------------------------------------------------------------- rate limiting

const windows = new Map<string, { count: number; reset: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, w] of windows) if (w.reset <= now) windows.delete(k);
}, 60_000).unref();

/**
 * Fixed-window limiter with IETF draft RateLimit headers (what cobalt sends). Returns false, having already
 * answered 429 `error.api.rate_exceeded`, when the caller is over the limit. `bucket` separates endpoints.
 */
export function rateLimit(req: IncomingMessage, res: ServerResponse, bucket = "default", max = config.rateLimitMax): boolean {
  if (max <= 0) return true;
  const key = `${bucket}:${clientIp(req)}`;
  const now = Date.now();
  let w = windows.get(key);
  if (!w || w.reset <= now) {
    w = { count: 0, reset: now + config.rateLimitWindow * 1000 };
    windows.set(key, w);
  }
  w.count++;
  const resetSec = Math.max(0, Math.ceil((w.reset - now) / 1000));
  res.setHeader("RateLimit-Policy", `${max};w=${config.rateLimitWindow}`);
  res.setHeader("RateLimit-Limit", String(max));
  res.setHeader("RateLimit-Remaining", String(Math.max(0, max - w.count)));
  res.setHeader("RateLimit-Reset", String(resetSec));
  if (w.count <= max) return true;
  const body = Buffer.from(JSON.stringify({ status: "error", error: { code: "error.api.rate_exceeded", context: { limit: config.rateLimitWindow } } }));
  res.writeHead(429, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Retry-After": String(resetSec) });
  res.end(body);
  return false;
}

// ---------------------------------------------------------------- SSRF

function privateV4(ip: string) {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isPrivateAddress(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return privateV4(ip);
  if (v !== 6) return true;
  const low = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
  if (mapped) return privateV4(mapped[1]);
  return low === "::" || low === "::1" || /^f[cd]/.test(low) || /^fe[89ab]/.test(low) || low.startsWith("ff");
}

/** Public mode: refuse links that point at this machine or a private network (before yt-dlp ever sees them). */
export async function isPublicUrl(raw: string): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (net.isIP(host)) return !isPrivateAddress(host);
  try {
    const addrs = await dns.lookup(host, { all: true, verbatim: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateAddress(a.address));
  } catch {
    return true; // unresolvable here: let yt-dlp report the real error
  }
}

// ---------------------------------------------------------------- capacity

export function diskIsLow(): boolean {
  if (config.minFreeDiskMb <= 0) return false;
  try {
    const s = fs.statfsSync(config.mediaDir);
    return (s.bavail * s.bsize) / 1048576 < config.minFreeDiskMb;
  } catch {
    return false;
  }
}
