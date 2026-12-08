import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Job, JobEvent } from "@vpd/shared";
import { config, thumbsDir, tmpDir } from "../config.js";
import { clientIp, clientOwner, rateLimit } from "../guard.js";
import { contentDisposition, mimeFor, readJson, sendJson, sendStatus, serveFile } from "../http.js";
import { capabilities, startEnhance } from "../media/enhance.js";
import { extractThumbnail, ffprobe, remuxFaststart, remuxTo, stripMetadata, type ProbeInfo } from "../media/ffmpeg.js";
import { auditionElevenLabsVoice, createVoiceSample, getCachedClip, matchElevenLabsVoice } from "../media/voice.js";
import { queue } from "../queue/jobs.js";
import { stores } from "../storage/adapters.js";
import { MEDIA_EXTS, registerFile } from "../storage/library.js";
import { getTunnel, tunnelUrl } from "../tunnels.js";
import { baseUrl } from "./download.js";

/** Routes our extensions under /api/*. Returns false when nothing matched. */
export async function handleApp(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  const m = req.method ?? "GET";
  let match: RegExpExecArray | null;
  // public mode: each visitor only sees and controls their own jobs
  const scope = config.isPublic ? clientOwner(req, url) : undefined;
  const mine = (jobId: string) => !scope || queue.ownerOf(jobId) === scope;

  if (p === "/api/health" && m === "GET") {
    sendJson(res, 200, { ok: true, version: config.version, mode: config.appMode, ...(config.isPublic ? {} : { mediaDir: config.mediaDir }) });
    return true;
  }

  // ---------- processing queue ----------
  if (p === "/api/jobs" && m === "GET") {
    sendJson(res, 200, { jobs: queue.list(scope) });
    return true;
  }
  if (p === "/api/jobs/events" && m === "GET") {
    jobEvents(req, res, scope);
    return true;
  }
  if ((match = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(p)) && m === "POST") {
    const id = decodeURIComponent(match[1]);
    const job = mine(id) ? queue.cancel(id) : null;
    job ? sendJson(res, 200, job) : sendStatus(res, 404);
    return true;
  }
  if ((match = /^\/api\/jobs\/([^/]+)$/.exec(p)) && m === "DELETE") {
    const id = decodeURIComponent(match[1]);
    sendStatus(res, mine(id) && queue.remove(id) ? 204 : 404);
    return true;
  }
  if ((match = /^\/api\/tunnels\/([^/]+)\/start$/.exec(p)) && m === "POST") {
    const t = getTunnel(decodeURIComponent(match[1]));
    if (!t || (scope && t.owner !== scope)) {
      sendStatus(res, 404);
      return true;
    }
    if (!rateLimit(req, res, "media")) return true;
    sendJson(res, 200, queue.start(t, tunnelUrl(baseUrl(req), t)));
    return true;
  }

  // public mode: no server library (visitors keep files on their own device)
  if (config.isPublic && p.startsWith("/api/media")) {
    sendStatus(res, 404);
    return true;
  }

  // ---------- upscaler ----------
  if (p === "/api/enhance/capabilities" && m === "GET") {
    sendJson(res, 200, await capabilities(url.searchParams.get("refresh") === "1"));
    return true;
  }
  if ((match = /^\/api\/media\/([^/]+)\/enhance$/.exec(p)) && m === "POST") {
    const media = await stores.catalog.getMediaById(decodeURIComponent(match[1]));
    if (!media) {
      sendStatus(res, 404);
      return true;
    }
    const result = await startEnhance(media, await readJson(req).catch(() => ({})), clientIp(req));
    if (result.ok) sendJson(res, 202, result.job);
    else sendJson(res, result.status, { status: "error", error: { code: result.code } });
    return true;
  }

  // ---------- ElevenLabs voice finder ----------
  if (p === "/api/voice/capabilities" && m === "GET") {
    sendJson(res, 200, { serverKeyConfigured: Boolean(config.elevenlabsApiKey), byokSupported: true });
    return true;
  }
  if ((match = /^\/api\/voice\/clips\/([^/]+)$/.exec(p)) && (m === "GET" || m === "HEAD")) {
    const clip = getCachedClip(match[1]);
    if (!clip) {
      sendStatus(res, 404);
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "audio/mpeg",
      "Content-Length": clip.length,
      "Cache-Control": "private, max-age=600",
    });
    if (m === "HEAD") res.end();
    else res.end(clip);
    return true;
  }
  if (p === "/api/voice/audition" && m === "POST") {
    if (!rateLimit(req, res)) return true;
    const body = (await readJson(req).catch(() => ({}))) as {
      voiceId?: string;
      text?: string;
      modelId?: string;
      hints?: Record<string, string | null>;
      allowStandIn?: boolean;
    };
    const byok = Array.isArray(req.headers["x-elevenlabs-key"])
      ? req.headers["x-elevenlabs-key"][0]
      : req.headers["x-elevenlabs-key"];
    const result = await auditionElevenLabsVoice(
      {
        voiceId: String(body.voiceId ?? ""),
        text: String(body.text ?? ""),
        modelId: body.modelId,
        hints:
          body.hints && typeof body.hints === "object"
            ? {
                gender: typeof body.hints.gender === "string" ? body.hints.gender : null,
                accent: typeof body.hints.accent === "string" ? body.hints.accent : null,
                age: typeof body.hints.age === "string" ? body.hints.age : null,
                useCase: typeof body.hints.useCase === "string" ? body.hints.useCase : null,
                description: typeof body.hints.description === "string" ? body.hints.description.slice(0, 500) : null,
              }
            : undefined,
        allowStandIn: body.allowStandIn !== false,
      },
      byok,
    );
    if (!result.ok) {
      sendJson(res, result.status, { status: "error", error: { code: result.code, ...(result.detail ? { context: { detail: result.detail } } : {}) } });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "audio/mpeg",
      "Content-Length": result.audio.length,
      "Cache-Control": "no-store",
      ...(result.standIn ? { "X-Voice-Stand-In": encodeURIComponent(JSON.stringify(result.standIn)) } : {}),
    });
    res.end(result.audio);
    return true;
  }
  if ((match = /^\/api\/media\/([^/]+)\/voice-sample$/.exec(p)) && m === "POST") {
    if (!rateLimit(req, res)) return true;
    const media = await stores.catalog.getMediaById(decodeURIComponent(match[1]));
    if (!media) {
      sendStatus(res, 404);
      return true;
    }
    const body = (await readJson(req).catch(() => ({}))) as Record<string, unknown>;
    const sample = await createVoiceSample(media, body);
    if (!sample.ok) {
      sendJson(res, sample.status, { status: "error", error: { code: sample.code } });
      return true;
    }
    const size = fs.statSync(sample.file).size;
    res.writeHead(200, {
      "Content-Type": "audio/mpeg",
      "Content-Length": size,
      "Content-Disposition": contentDisposition("attachment", sample.filename),
    });
    const stream = fs.createReadStream(sample.file);
    stream.pipe(res);
    stream.on("close", sample.cleanup);
    res.on("close", () => stream.destroy());
    return true;
  }
  if ((match = /^\/api\/media\/([^/]+)\/voice-match$/.exec(p)) && m === "POST") {
    if (!rateLimit(req, res)) return true;
    const media = await stores.catalog.getMediaById(decodeURIComponent(match[1]));
    if (!media) {
      sendStatus(res, 404);
      return true;
    }
    const body = (await readJson(req).catch(() => ({}))) as Record<string, unknown>;
    const byok = Array.isArray(req.headers["x-elevenlabs-key"])
      ? req.headers["x-elevenlabs-key"][0]
      : req.headers["x-elevenlabs-key"];
    const result = await matchElevenLabsVoice(media, body, byok);
    if (result.ok) sendJson(res, 200, result.data);
    else sendJson(res, result.status, { status: "error", error: { code: result.code } });
    return true;
  }

  // ---------- library ----------
  if (p === "/api/media" && m === "GET") {
    const q = url.searchParams.get("q") ?? undefined;
    const rawLimit = Number(url.searchParams.get("limit") ?? "0");
    const rawOffset = Number(url.searchParams.get("offset") ?? "0");
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 200;
    const offset = Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
    const items = await stores.catalog.listMedia({ query: q, limit, offset });
    const total = stores.catalog.countMedia(q);
    const totalAll = q ? stores.catalog.countMedia() : total;
    sendJson(res, 200, {
      items,
      total,
      totalAll,
      maxItems: config.libraryMaxItems,
      maxUploadBytes: config.remuxMaxMb * 1024 * 1024,
    });
    return true;
  }
  if (p === "/api/media/import" && m === "POST") {
    if (config.isPublic) {
      sendJson(res, 403, { status: "error", error: { code: "error.api.auth.not_configured" } });
      return true;
    }
    await importMedia(req, res);
    return true;
  }
  if ((match = /^\/api\/media\/([^/]+)\/thumb$/.exec(p)) && (m === "GET" || m === "HEAD")) {
    await serveThumbnail(req, res, decodeURIComponent(match[1]));
    return true;
  }
  if ((match = /^\/api\/media\/([^/]+)\/stream$/.exec(p)) && (m === "GET" || m === "HEAD")) {
    const media = await stores.catalog.getMediaById(decodeURIComponent(match[1]));
    const file = media ? stores.storage.localPath(media.storageKey) : null;
    if (!media || !file) {
      sendStatus(res, 404);
      return true;
    }
    const download = url.searchParams.get("download") === "1";
    serveFile(req, res, file, { disposition: download ? "attachment" : "inline", filename: media.filename });
    return true;
  }
  if ((match = /^\/api\/media\/([^/]+)$/.exec(p))) {
    const id = decodeURIComponent(match[1]);
    const media = await stores.catalog.getMediaById(id);
    if (!media) {
      sendStatus(res, 404);
      return true;
    }
    if (m === "GET") {
      sendJson(res, 200, media);
    } else if (m === "PATCH") {
      const body = (await readJson(req).catch(() => ({}))) as { resumeSec?: unknown; tags?: unknown; notes?: unknown };
      if (typeof body.resumeSec === "number" && Number.isFinite(body.resumeSec)) {
        await stores.catalog.updateResumePosition(id, Math.max(0, body.resumeSec));
      }
      if (Array.isArray(body.tags) || body.notes !== undefined) {
        const tags = Array.isArray(body.tags) ? body.tags.map(String) : media.tags;
        const notes = body.notes === undefined ? media.notes : body.notes === null ? null : String(body.notes);
        await stores.catalog.updateTagsAndNotes(id, tags, notes);
      }
      sendJson(res, 200, await stores.catalog.getMediaById(id));
    } else if (m === "DELETE") {
      await stores.storage.delete(media.storageKey);
      await stores.catalog.deleteMedia(id);
      await stores.vector.deleteByMediaId(id);
      fs.rmSync(path.join(thumbsDir, `${id}.jpg`), { force: true });
      sendStatus(res, 204);
    } else {
      sendStatus(res, 405);
    }
    return true;
  }

  // ---------- remux tool ----------
  if (p === "/api/remux" && m === "POST") {
    await remux(req, res);
    return true;
  }

  return false;
}

/** open SSE streams → the owner they may see (undefined = everything, local mode) */
const sseClients = new Map<ServerResponse, string | undefined>();

function broadcast(event: JobEvent) {
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  const owner = queue.ownerOf(event.jobs[0]?.id ?? "");
  for (const [client, scope] of sseClients) if (!scope || scope === owner) client.write(frame);
}
queue.on("update", (job: Job) => broadcast({ type: "update", jobs: [job] }));
queue.on("remove", (job: Job) => broadcast({ type: "remove", jobs: [job] }));

function jobEvents(req: IncomingMessage, res: ServerResponse, scope?: string) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  res.write(`retry: 2000\ndata: ${JSON.stringify({ type: "snapshot", jobs: queue.list(scope) } satisfies JobEvent)}\n\n`);
  sseClients.set(res, scope);
  const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  req.on("close", () => {
    clearInterval(ping);
    sseClients.delete(res);
  });
}

const summary = (p: ProbeInfo | null) =>
  p && {
    majorBrand: p.majorBrand,
    fragmented: p.fragmented,
    durationSec: p.durationSec,
    sizeBytes: p.sizeBytes,
    videoCodec: p.videoCodec,
    audioCodec: p.audioCodec,
  };

async function remux(req: IncomingMessage, res: ServerResponse) {
  const rawName = decodeURIComponent(String(req.headers["x-filename"] ?? "file.mp4"));
  const name = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "file.mp4";
  const ext = path.extname(name).toLowerCase();
  if (!MEDIA_EXTS.has(ext)) {
    sendJson(res, 400, { status: "error", error: { code: "error.api.invalid_body" } });
    return;
  }

  if (!rateLimit(req, res, "remux")) return;
  const maxBytes = config.remuxMaxMb * 1048576;
  const tooBig = () => sendJson(res, 413, { status: "error", error: { code: "error.api.content.too_long" } });
  if (Number(req.headers["content-length"] ?? 0) > maxBytes) return tooBig();
  let received = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      received += chunk.length;
      done(received > maxBytes ? new Error("upload too large") : null, chunk);
    },
  });

  const id = crypto.randomBytes(8).toString("hex");
  const input = path.join(tmpDir, `remux-in-${id}${ext}`);
  const output = path.join(tmpDir, `remux-out-${id}${ext}`);
  const cleanup = () => {
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
  };

  try {
    try {
      await pipeline(req, cap, fs.createWriteStream(input));
    } catch (err) {
      cleanup();
      if (received > maxBytes) return tooBig();
      throw err;
    }
    const before = await ffprobe(input);
    const stripMeta = req.headers["x-strip-metadata"] === "1" || req.headers["x-strip-metadata"] === "true";
    if (!before || !(await remuxTo(input, output, { stripMetadata: stripMeta }))) {
      cleanup();
      sendJson(res, 422, { status: "error", error: { code: "error.api.fetch.critical" } });
      return;
    }
    const after = await ffprobe(output);
    const outName = name.replace(/(\.[^.]+)$/, " (remux)$1");
    const size = fs.statSync(output).size;
    res.writeHead(200, {
      "Content-Type": mimeFor(output),
      "Content-Length": size,
      "Content-Disposition": contentDisposition("attachment", outName),
      "X-Probe-Before": encodeURIComponent(JSON.stringify(summary(before))),
      "X-Probe-After": encodeURIComponent(JSON.stringify(summary(after))),
    });
    const stream = fs.createReadStream(output);
    stream.pipe(res);
    stream.on("close", cleanup);
    res.on("close", () => stream.destroy());
  } catch (err) {
    cleanup();
    if (!res.headersSent) sendJson(res, 500, { status: "error", error: { code: "error.api.fetch.critical" } });
    else res.destroy(err as Error);
  }
}

function safeHeaderDecode(raw: string | string[] | undefined, fallback = ""): string {
  if (!raw) return fallback;
  const s = Array.isArray(raw) ? raw[0] : raw;
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function uniqueMediaPath(baseName: string, ext: string): string {
  const clean = baseName.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "imported";
  for (let n = 1; ; n++) {
    const candidate = path.join(config.mediaDir, `${clean}${n > 1 ? ` (${n})` : ""}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
}

async function importMedia(req: IncomingMessage, res: ServerResponse) {
  if (!rateLimit(req, res)) return;
  if (config.libraryMaxItems > 0 && stores.catalog.countMedia() >= config.libraryMaxItems) {
    sendJson(res, 409, { status: "error", error: { code: "error.library.full", context: { limit: config.libraryMaxItems } } });
    return;
  }

  const rawName = safeHeaderDecode(req.headers["x-filename"], "import.mp4");
  const name = path.basename(rawName).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") || "import.mp4";
  const ext = path.extname(name).toLowerCase();
  if (!MEDIA_EXTS.has(ext)) {
    sendJson(res, 400, { status: "error", error: { code: "error.api.invalid_body" } });
    return;
  }

  const maxBytes = config.remuxMaxMb * 1024 * 1024;
  const cl = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(cl) && cl > maxBytes) {
    sendJson(res, 413, { status: "error", error: { code: "error.api.content.too_long" } });
    return;
  }

  const title = safeHeaderDecode(req.headers["x-title"]).trim() || name.replace(/\.[^.]+$/, "");
  const tagsRaw = safeHeaderDecode(req.headers["x-tags"]);
  const tags = tagsRaw
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 20);
  const notes = safeHeaderDecode(req.headers["x-notes"]).trim() || null;
  const stripMeta = req.headers["x-strip-metadata"] === "1" || req.headers["x-strip-metadata"] === "true";
  const autoRemux = req.headers["x-remux"] !== "0" && req.headers["x-remux"] !== "false";

  const id = crypto.randomBytes(8).toString("hex");
  const tmpFile = path.join(tmpDir, `import-${id}${ext}`);
  const cleanup = () => fs.rmSync(tmpFile, { force: true });

  let received = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      received += chunk.length;
      if (received > maxBytes) cb(new Error("LIMIT"));
      else cb(null, chunk);
    },
  });

  try {
    try {
      await pipeline(req, cap, fs.createWriteStream(tmpFile));
    } catch (err) {
      cleanup();
      if (received > maxBytes) {
        sendJson(res, 413, { status: "error", error: { code: "error.api.content.too_long" } });
        return;
      }
      throw err;
    }

    let info = await ffprobe(tmpFile);
    if (!info || (!info.hasVideo && !info.hasAudio)) {
      cleanup();
      sendJson(res, 422, { status: "error", error: { code: "error.api.invalid_body" } });
      return;
    }

    let wasRemuxed = false;
    let stripped = false;
    if (autoRemux && info.fragmented) {
      wasRemuxed = await remuxFaststart(tmpFile, { stripMetadata: stripMeta });
      if (wasRemuxed) {
        info = await ffprobe(tmpFile);
        if (stripMeta) stripped = true;
      }
    }
    if (stripMeta && !stripped) {
      if (await stripMetadata(tmpFile)) info = await ffprobe(tmpFile);
    }

    const dest = uniqueMediaPath(path.basename(name, ext), ext);
    try {
      fs.renameSync(tmpFile, dest);
    } catch {
      fs.copyFileSync(tmpFile, dest);
      fs.rmSync(tmpFile, { force: true });
    }

    const item = await registerFile(dest, {
      platform: "local",
      title,
      tags,
      notes,
      wasRemuxed,
      probe: info,
    });

    if (item.width && item.height) {
      const thumbPath = path.join(thumbsDir, `${item.id}.jpg`);
      void extractThumbnail(dest, thumbPath, item.durationSec).catch(() => {});
    }

    if (stores.vector.isEnabled()) {
      const text = [item.title, item.tags.join(" "), item.notes ?? ""].filter(Boolean).join("\n");
      void stores.vector
        .upsertChunks([{ chunkId: `${item.id}:meta`, mediaId: item.id, text, metadata: { platform: item.platform } }])
        .catch(() => {});
    }

    sendJson(res, 201, item);
  } catch (err) {
    cleanup();
    if (!res.headersSent) sendJson(res, 500, { status: "error", error: { code: "error.api.fetch.critical" } });
    else res.destroy(err as Error);
  }
}

const thumbLocks = new Map<string, Promise<boolean>>();

async function serveThumbnail(req: IncomingMessage, res: ServerResponse, id: string) {
  const media = await stores.catalog.getMediaById(id);
  if (!media || !media.width || !media.height) {
    sendStatus(res, 404);
    return;
  }
  const src = stores.storage.localPath(media.storageKey);
  if (!src || !fs.existsSync(src)) {
    sendStatus(res, 404);
    return;
  }
  const thumbPath = path.join(thumbsDir, `${media.id}.jpg`);
  if (!fs.existsSync(thumbPath)) {
    let pending = thumbLocks.get(media.id);
    if (!pending) {
      pending = extractThumbnail(src, thumbPath, media.durationSec).finally(() => thumbLocks.delete(media.id));
      thumbLocks.set(media.id, pending);
    }
    const ok = await pending;
    if (!ok || !fs.existsSync(thumbPath)) {
      sendStatus(res, 404);
      return;
    }
  }
  const stat = fs.statSync(thumbPath);
  res.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Content-Length": stat.size,
    "Cache-Control": "public, max-age=86400",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(thumbPath).pipe(res);
}

