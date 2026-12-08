import { spawn } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { config } from "../config.js";
import { childEnv, run } from "./proc.js";

interface Input {
  url: string;
  headers: Record<string, string>;
}
interface Resolved {
  at: number;
  inputs: Input[];
  vertical: boolean;
}

const TTL_MS = 30 * 60_000;
const resolved = new Map<string, Resolved>();
const pending = new Map<string, Promise<Resolved | null>>();
let streams = 0;
export const MAX_PREVIEW_STREAMS = 6;

interface Fmt {
  url?: string;
  http_headers?: Record<string, string>;
  cookies?: string;
  width?: number;
  height?: number;
}

function toInput(f: Fmt): Input | null {
  if (!f.url) return null;
  const headers = { ...(f.http_headers ?? {}) };
  if (f.cookies) {
    const pairs = [...f.cookies.matchAll(/(?:^|;\s*)([^=;\s]+)=("[^"]*"|[^;]*)/g)]
      .map(([, k, v]) => [k, v.replace(/^"|"$/g, "")] as const)
      .filter(([k]) => !/^(domain|path|expires|max-age|secure|httponly|samesite)$/i.test(k));
    if (pairs.length) headers.Cookie = pairs.map(([k, v]) => `${k}=${v}`).join("; ");
  }
  return { url: f.url, headers };
}

export const hasInstagramTestCookies = () => Boolean(config.instagramCookiesFile) && fs.existsSync(config.instagramCookiesFile);

export function resolvePreview(pageUrl: string): Promise<Resolved | null> {
  const hit = resolved.get(pageUrl);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit);
  const inflight = pending.get(pageUrl);
  if (inflight) return inflight;

  const job = (async () => {
    const base = ["-J", "--no-warnings", "--no-playlist", "--color", "never", "-f", "bv*+ba/b", "-S", "vcodec:h264,res:720,acodec:aac"];
    let out = await run(config.ytdlp, [...base, pageUrl], { timeoutMs: 45_000 });
    if (out.code !== 0 && /instagram\.com\//i.test(pageUrl) && hasInstagramTestCookies()) {
      out = await run(config.ytdlp, [...base, "--cookies", config.instagramCookiesFile, pageUrl], { timeoutMs: 45_000 });
    }
    if (out.code !== 0) return null;
    let info: Fmt & { requested_formats?: Fmt[] };
    try {
      info = JSON.parse(out.stdout);
    } catch {
      return null;
    }
    const fmts = info.requested_formats?.length ? info.requested_formats : [info];
    const inputs = fmts.map(toInput).filter((i): i is Input => i !== null);
    if (!inputs.length) return null;
    const v = fmts.find((f) => f.width && f.height) ?? info;
    const r: Resolved = { at: Date.now(), inputs, vertical: (v.height ?? 0) > (v.width ?? 0) };
    resolved.set(pageUrl, r);
    if (resolved.size > 500) resolved.delete(resolved.keys().next().value!);
    return r;
  })().finally(() => pending.delete(pageUrl));
  pending.set(pageUrl, job);
  return job;
}

export async function streamPreview(req: IncomingMessage, res: ServerResponse, pageUrl: string): Promise<void> {
  if (streams >= MAX_PREVIEW_STREAMS) {
    res.writeHead(503, { "Retry-After": "5" }).end();
    return;
  }
  const r = await resolvePreview(pageUrl);
  if (!r) {
    res.writeHead(404).end();
    return;
  }
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin"];
  for (const input of r.inputs) {
    const h = Object.entries(input.headers)
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join("");
    if (h) args.push("-headers", h);
    args.push("-reconnect", "1", "-reconnect_streamed", "1", "-i", input.url);
  }
  if (r.inputs.length > 1) args.push("-map", "0:v:0", "-map", "1:a:0?");
  else args.push("-map", "0:v:0?", "-map", "0:a:0?");
  args.push("-c", "copy", "-movflags", "frag_keyframe+empty_moov+default_base_moof", "-f", "mp4", "pipe:1");

  streams++;
  const ff = spawn(config.ffmpeg, args, { env: childEnv, windowsHide: true });
  let started = false;
  let stderr = "";
  ff.stderr.setEncoding("utf8").on("data", (d: string) => (stderr = (stderr + d).slice(-2000)));
  ff.stdout.on("data", (chunk: Buffer) => {
    if (!started) {
      started = true;
      res.writeHead(200, { "Content-Type": "video/mp4", "Cache-Control": "no-store", "X-Preview-Vertical": r.vertical ? "1" : "0" });
    }
    if (!res.write(chunk)) {
      ff.stdout.pause();
      res.once("drain", () => ff.stdout.resume());
    }
  });
  const stop = () => {
    if (ff.exitCode === null) ff.kill("SIGKILL");
  };
  req.on("close", stop);
  res.on("close", stop);
  ff.on("close", (code) => {
    streams--;
    if (!started) {
      resolved.delete(pageUrl);
      if (code !== 0) console.warn("[preview] ffmpeg failed:", stderr.trim().split("\n").at(-1));
      if (!res.headersSent) res.writeHead(502).end();
    } else res.end();
  });
}
