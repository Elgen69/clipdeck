import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { config } from "../config.js";
import { isPublicUrl, rateLimit } from "../guard.js";
import { readJson, sendJson, sendStatus } from "../http.js";
import { run } from "../media/proc.js";
import { classifyError } from "../media/ytdlp.js";
import { baseUrl } from "./download.js";

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const RESOLVE_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_SESSIONS = 200;

interface StreamSession {
  id: string;
  sourceUrl: string;
  streamUrl: string;
  isHls: boolean;
  headers: Record<string, string>;
  title: string;
  platform: string;
  extractorId: string | null;
  uploader: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  thumb: string | null;
  exp: number;
}

export interface ResolvedStreamResponse {
  streamId: string;
  playbackUrl: string;
  isHls: boolean;
  title: string;
  platform: string;
  extractorId: string | null;
  uploader: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  thumb: string | null;
  sourceUrl: string;
}

const sessions = new Map<string, StreamSession>();
const cacheByUrl = new Map<string, { sessionId: string; expiresAt: number }>();

setInterval(() => {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.exp <= now) sessions.delete(id);
  }
  for (const [u, c] of cacheByUrl) {
    if (c.expiresAt <= now || !sessions.has(c.sessionId)) cacheByUrl.delete(u);
  }
}, 60_000).unref();

function signProxy(sid: string, targetUrl: string): string {
  return crypto
    .createHmac("sha256", config.tunnelSecret)
    .update(`play:${sid}:${targetUrl}`)
    .digest("base64url")
    .slice(0, 32);
}

function verifyProxySig(sid: string, targetUrl: string, given: string): boolean {
  const expected = Buffer.from(signProxy(sid, targetUrl));
  const actual = Buffer.from(given);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function makeProxyUrl(base: string, sid: string, targetUrl?: string): string {
  const effective = targetUrl ?? "";
  const sig = signProxy(sid, effective);
  const qs = new URLSearchParams({ sid, sig });
  if (targetUrl) qs.set("u", targetUrl);
  return `${base}/api/play/proxy?${qs.toString()}`;
}

function buildResponse(base: string, s: StreamSession): ResolvedStreamResponse {
  return {
    streamId: s.id,
    playbackUrl: makeProxyUrl(base, s.id),
    isHls: s.isHls,
    title: s.title,
    platform: s.platform,
    extractorId: s.extractorId,
    uploader: s.uploader,
    durationSec: s.durationSec,
    width: s.width,
    height: s.height,
    thumb: s.thumb,
    sourceUrl: s.sourceUrl,
  };
}

function sanitizeHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") continue;
    const lower = k.toLowerCase();
    if (["host", "connection", "accept-encoding", "content-length", "transfer-encoding"].includes(lower)) continue;
    out[k] = v;
  }
  return out;
}

interface YtFormat {
  url?: unknown;
  manifest_url?: unknown;
  protocol?: unknown;
  ext?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  width?: unknown;
  height?: unknown;
  http_headers?: unknown;
  cookies?: unknown;
}

function cookieHeader(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const pairs = [...raw.matchAll(/(?:^|;\s*)([^=;\s]+)=("[^"]*"|[^;]*)/g)]
    .map(([, k, v]) => [k, v.replace(/^"|"$/g, "")] as const)
    .filter(([k]) => !/^(domain|path|expires|max-age|secure|httponly|samesite)$/i.test(k));
  return pairs.length ? pairs.map(([k, v]) => `${k}=${v}`).join("; ") : null;
}

const num =(v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const httpUrl = (v: unknown) => (typeof v === "string" && v.startsWith("http") ? v : null);
const isHlsFormat = (f: YtFormat) => String(f.protocol ?? "").includes("m3u8") || String(f.url ?? "").includes(".m3u8");
const hasVideo = (f: YtFormat) => f.vcodec !== "none" && f.vcodec !== undefined;
const hasAudio = (f: YtFormat) => f.acodec !== "none" && f.acodec !== undefined;
const isH264 = (f: YtFormat) => /^(avc|h264)/i.test(String(f.vcodec ?? ""));

function pickPlayableFormat(info: Record<string, unknown>): {
  url: string;
  isHls: boolean;
  headers: Record<string, string>;
  width: number | null;
  height: number | null;
} | null {
  const formats: YtFormat[] = Array.isArray(info.formats) ? (info.formats as YtFormat[]) : [];
  const shape = (f: YtFormat, url: string, isHls: boolean) => {
    const headers = sanitizeHeaders(f.http_headers ?? info.http_headers);
    const cookie = cookieHeader(f.cookies ?? info.cookies);
    if (cookie && !headers.Cookie) headers.Cookie = cookie;
    return { url, isHls, headers, width: num(f.width), height: num(f.height) };
  };

  const progressive = formats
    .filter((f) => httpUrl(f.url) && !isHlsFormat(f) && hasVideo(f) && hasAudio(f) && (num(f.height) ?? 0) <= 1080)
    .sort((a, b) => Number(isH264(b)) - Number(isH264(a)) || (num(b.height) ?? 0) - (num(a.height) ?? 0));
  if (progressive[0]) return shape(progressive[0], httpUrl(progressive[0].url)!, false);

  const hlsMuxed = formats
    .filter((f) => isHlsFormat(f) && httpUrl(f.url) && hasVideo(f) && hasAudio(f) && (num(f.height) ?? 0) <= 1080)
    .sort((a, b) => (num(b.height) ?? 0) - (num(a.height) ?? 0))[0];
  if (hlsMuxed) return shape(hlsMuxed, httpUrl(hlsMuxed.url)!, true);

  const master = formats.find((f) => isHlsFormat(f) && httpUrl(f.manifest_url));
  if (master) return shape({ ...master, width: null, height: null }, httpUrl(master.manifest_url)!, true);

  const primary = (Array.isArray(info.requested_downloads) ? (info.requested_downloads[0] as YtFormat | undefined) : undefined) ?? (info as YtFormat);
  const direct = httpUrl(primary.url);
  if (direct) return shape({ ...primary, width: primary.width ?? info.width, height: primary.height ?? info.height }, direct, isHlsFormat(primary) || primary.ext === "m3u8");
  return null;
}

export function rewriteHlsPlaylist(manifest: string, manifestUrl: string, base: string, sid: string): string {
  const resolveAndSign = (uri: string): string => {
    const trimmed = uri.trim();
    if (!trimmed) return uri;
    try {
      const abs = new URL(trimmed, manifestUrl).toString();
      if (!abs.startsWith("http://") && !abs.startsWith("https://")) return uri;
      return makeProxyUrl(base, sid, abs);
    } catch {
      return uri;
    }
  };

  return manifest
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${resolveAndSign(uri)}"`);
      }
      return resolveAndSign(trimmed);
    })
    .join("\n");
}

function storeSession(session: StreamSession) {
  if (sessions.size >= MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (oldestKey) sessions.delete(oldestKey);
  }
  sessions.set(session.id, session);
}

export async function handleStreamProxy(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  const m = req.method ?? "GET";

  if (p === "/api/play/resolve" && m === "POST") {
    if (!rateLimit(req, res, "play")) return true;

    let body: unknown;
    try {
      body = await readJson(req);
    } catch {
      sendJson(res, 400, { status: "error", error: { code: "error.api.invalid_body" } });
      return true;
    }
    const rawUrl = typeof (body as { url?: unknown })?.url === "string" ? (body as { url: string }).url.trim() : "";
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      sendJson(res, 400, { status: "error", error: { code: "error.api.link.invalid" } });
      return true;
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      sendJson(res, 400, { status: "error", error: { code: "error.api.link.invalid" } });
      return true;
    }
    if (config.isPublic && !(await isPublicUrl(parsedUrl.toString()))) {
      sendJson(res, 400, { status: "error", error: { code: "error.api.link.invalid" } });
      return true;
    }

    const normalizedUrl = parsedUrl.toString();
    const base = baseUrl(req);
    const cached = cacheByUrl.get(normalizedUrl);
    if (cached && cached.expiresAt > Date.now()) {
      const existing = sessions.get(cached.sessionId);
      if (existing && existing.exp > Date.now()) {
        sendJson(res, 200, buildResponse(base, existing));
        return true;
      }
    }

    const args = [
      ...(config.allowGenericExtractor ? [] : ["--use-extractors", "default,-generic"]),
      "--no-playlist",
      "--no-warnings",
      "--color",
      "never",
      "-J",
      "--",
      normalizedUrl,
    ];

    const result = await run(config.ytdlp, args, { timeoutMs: 45_000 });
    if (result.code !== 0) {
      const code = classifyError(result.stderr || result.stdout);
      sendJson(res, 400, { status: "error", error: { code } });
      return true;
    }

    let info: Record<string, any>;
    try {
      info = JSON.parse(result.stdout);
    } catch {
      sendJson(res, 502, { status: "error", error: { code: "error.api.fetch.fail" } });
      return true;
    }

    const picked = pickPlayableFormat(info);
    if (!picked) {
      sendJson(res, 400, { status: "error", error: { code: "error.api.fetch.empty" } });
      return true;
    }
    if (config.isPublic && !(await isPublicUrl(picked.url))) {
      sendJson(res, 400, { status: "error", error: { code: "error.api.link.invalid" } });
      return true;
    }

    const platform = String(info.extractor_key ?? info.extractor ?? "web").toLowerCase().replace(/:.*$/, "");
    const thumbs = Array.isArray(info.thumbnails) ? info.thumbnails : [];
    const thumb: string | null =
      typeof info.thumbnail === "string"
        ? info.thumbnail
        : typeof thumbs.at(-1)?.url === "string"
          ? thumbs.at(-1).url
          : null;

    const session: StreamSession = {
      id: crypto.randomBytes(12).toString("base64url"),
      sourceUrl: normalizedUrl,
      streamUrl: picked.url,
      isHls: picked.isHls,
      headers: picked.headers,
      title: String(info.title ?? parsedUrl.hostname),
      platform,
      extractorId: typeof info.id === "string" ? info.id : null,
      uploader: typeof info.uploader === "string" ? info.uploader : typeof info.channel === "string" ? info.channel : null,
      durationSec: typeof info.duration === "number" && Number.isFinite(info.duration) ? info.duration : null,
      width: picked.width,
      height: picked.height,
      thumb,
      exp: Date.now() + SESSION_TTL_MS,
    };

    storeSession(session);
    cacheByUrl.set(normalizedUrl, { sessionId: session.id, expiresAt: Date.now() + RESOLVE_CACHE_TTL_MS });
    sendJson(res, 200, buildResponse(base, session));
    return true;
  }

  if (p === "/api/play/proxy" && (m === "GET" || m === "HEAD")) {
    const sid = url.searchParams.get("sid") ?? "";
    const sig = url.searchParams.get("sig") ?? "";
    const subUrl = url.searchParams.get("u") ?? "";

    const session = sessions.get(sid);
    if (!session || session.exp <= Date.now()) {
      if (session) sessions.delete(sid);
      sendStatus(res, 404);
      return true;
    }
    if (!verifyProxySig(sid, subUrl, sig)) {
      sendStatus(res, 401);
      return true;
    }

    const targetUrl = subUrl || session.streamUrl;
    if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
      sendStatus(res, 400);
      return true;
    }
    if (config.isPublic && !(await isPublicUrl(targetUrl))) {
      sendStatus(res, 403);
      return true;
    }

    const upstreamHeaders: Record<string, string> = { ...session.headers };
    if (typeof req.headers.range === "string") {
      upstreamHeaders.Range = req.headers.range;
    }

    const ac = new AbortController();
    const onClose = () => ac.abort();
    req.on("close", onClose);

    try {
      const upstream = await fetch(targetUrl, {
        method: m,
        headers: upstreamHeaders,
        redirect: "follow",
        signal: ac.signal,
      });

      if (!upstream.ok && upstream.status !== 206) {
        sendStatus(res, upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502);
        return true;
      }

      const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
      const finalUrl = upstream.url || targetUrl;
      const looksLikePlaylist =
        contentType.toLowerCase().includes("mpegurl") ||
        finalUrl.toLowerCase().includes(".m3u8") ||
        (!subUrl && session.isHls);

      if (looksLikePlaylist && m === "GET") {
        const bytes = Buffer.from(await upstream.arrayBuffer());
        const head = bytes.subarray(0, 64).toString("latin1").replace(/^﻿|^\xEF\xBB\xBF/, "").trimStart();
        if (head.startsWith("#EXTM3U")) {
          const text = bytes.toString("utf8");
          const rewritten = rewriteHlsPlaylist(text, finalUrl, baseUrl(req), session.id);
          const buf = Buffer.from(rewritten, "utf8");
          res.writeHead(200, {
            "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
            "Content-Length": buf.length,
            "Cache-Control": "no-store",
            "Access-Control-Allow-Origin": "*",
          });
          res.end(buf);
          return true;
        }
        res.writeHead(upstream.status, {
          "Content-Type": contentType,
          "Content-Length": bytes.length,
          "Access-Control-Allow-Origin": "*",
        });
        res.end(bytes);
        return true;
      }

      const outHeaders: Record<string, string> = {
        "Content-Type": contentType,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "private, max-age=300",
      };
      const cl = upstream.headers.get("content-length");
      if (cl) outHeaders["Content-Length"] = cl;
      const cr = upstream.headers.get("content-range");
      if (cr) outHeaders["Content-Range"] = cr;
      const ar = upstream.headers.get("accept-ranges");
      if (ar) outHeaders["Accept-Ranges"] = ar;

      res.writeHead(upstream.status, outHeaders);
      if (m === "HEAD" || !upstream.body) {
        res.end();
        return true;
      }

      const nodeStream = Readable.fromWeb(upstream.body as unknown as WebReadableStream);
      nodeStream.on("error", () => {
        if (!res.writableEnded) res.destroy();
      });
      nodeStream.pipe(res);
      return true;
    } catch {
      if (!res.headersSent) sendStatus(res, 502);
      else res.destroy();
      return true;
    } finally {
      req.off("close", onClose);
    }
  }

  return false;
}
