import type { IncomingMessage, ServerResponse } from "node:http";
import {
  FEATURED_SERVICES,
  parseCobaltRequest,
  type CobaltResponse,
  type ErrorCode,
  type InstanceInfo,
  type PickerResponse,
} from "@vpd/shared";
import path from "node:path";
import { config, ephemeralDir } from "../config.js";
import { clientOwner, diskIsLow, isPublicUrl, rateLimit } from "../guard.js";
import { readJson, sendJson, sendStatus, serveFile } from "../http.js";
import { probe } from "../media/ytdlp.js";
import { queue } from "../queue/jobs.js";
import { createTunnel, tunnelUrl, verifyTunnel } from "../tunnels.js";

const startTime = String(Date.now());

export function baseUrl(req: IncomingMessage) {
  return config.publicUrl || `http://${req.headers.host ?? `${config.host}:${config.port}`}`;
}

const fail = (res: ServerResponse, code: ErrorCode, context?: { service?: string; limit?: number }, status = 400) =>
  sendJson(res, status, { status: "error", error: { code, ...(context ? { context } : {}) } } satisfies CobaltResponse);

/** GET / */
export function instanceInfo(req: IncomingMessage, res: ServerResponse) {
  const info: InstanceInfo = {
    cobalt: { version: config.version, url: baseUrl(req), startTime, services: [...FEATURED_SERVICES] },
    git: { commit: "unknown", branch: "main", remote: "local" },
    vpd: { mode: config.appMode, library: !config.isPublic, serverEnhance: config.enhanceEnabled, cookies: !config.isPublic },
  };
  sendJson(res, 200, info);
}

/** POST / */
export async function requestMedia(req: IncomingMessage, res: ServerResponse) {
  if (config.apiKey) {
    const auth = req.headers.authorization ?? "";
    if (!auth) return fail(res, "error.api.auth.key.missing", undefined, 401);
    if (auth !== `Api-Key ${config.apiKey}`) return fail(res, "error.api.auth.key.invalid", undefined, 401);
  }
  if (!rateLimit(req, res, "media")) return;
  if (!String(req.headers["content-type"] ?? "").includes("application/json")) {
    return fail(res, "error.api.invalid_body");
  }

  let body: unknown;
  try {
    body = await readJson(req);
  } catch {
    return fail(res, "error.api.invalid_body");
  }
  const parsed = parseCobaltRequest(body);
  if (!parsed.ok) return fail(res, parsed.code);
  const request = parsed.value;
  const owner = clientOwner(req);

  if (config.isPublic) {
    request.cookiesFromBrowser = "none"; // never read the server's browser for strangers
    if (!(await isPublicUrl(request.url))) return fail(res, "error.api.link.invalid");
  }
  if (config.maxJobsPerClient > 0) {
    const active = queue.list(owner).filter((j) => j.status === "queued" || j.status === "downloading" || j.status === "processing");
    if (active.length >= config.maxJobsPerClient) return fail(res, "error.api.rate_exceeded", { limit: config.rateLimitWindow }, 429);
  }
  if (diskIsLow()) return fail(res, "error.api.capacity", undefined, 503);

  let info;
  try {
    info = await probe(request);
  } catch (code) {
    return fail(res, (typeof code === "string" ? code : "error.api.fetch.fail") as ErrorCode);
  }
  const base = baseUrl(req);

  if (info.kind === "playlist") {
    const picker: PickerResponse = {
      status: "picker",
      picker: info.entries.map((entry) => {
        const tunnel = createTunnel({
          request: { ...request, url: entry.url },
          service: info.service,
          title: entry.title,
          filename: entry.title,
          thumb: entry.thumb,
          owner,
        });
        if (config.isPublic) tunnel.home = path.join(ephemeralDir, tunnel.id);
        return { type: "video", url: tunnelUrl(base, tunnel), ...(entry.thumb ? { thumb: entry.thumb } : {}), title: entry.title };
      }),
    };
    return sendJson(res, 200, picker);
  }

  if (info.isLive) return fail(res, "error.api.content.video.live", { service: info.service });
  if (config.durationLimit && info.durationSec && info.durationSec > config.durationLimit) {
    return fail(res, "error.api.content.too_long", { service: info.service, limit: config.durationLimit });
  }

  const tunnel = createTunnel({ request, service: info.service, title: info.title, filename: info.filename, owner });
  if (config.isPublic) tunnel.home = path.join(ephemeralDir, tunnel.id);
  const url = tunnelUrl(base, tunnel);
  // Unlike cobalt's live proxy, we download to the library right away; the tunnel serves the finished file.
  queue.start(tunnel, url);
  sendJson(res, 200, { status: "tunnel", url, filename: info.filename } satisfies CobaltResponse);
}

/** POST /session: Turnstile isn't used on a local instance. */
export function session(_req: IncomingMessage, res: ServerResponse) {
  fail(res, "error.api.auth.not_configured");
}

/** GET /tunnel: starts the job if needed, waits for it, then streams the file (Range supported). */
export async function tunnel(req: IncomingMessage, res: ServerResponse, params: URLSearchParams) {
  const found = verifyTunnel(params);
  if (!found.ok) return sendStatus(res, found.status);
  const t = found.tunnel;

  const job = queue.start(t, tunnelUrl(baseUrl(req), t));
  const finished = await queue.waitFor(job.id);
  if (res.destroyed) return;
  if (finished.status !== "done") return sendStatus(res, finished.error === "error.api.fetch.rate" ? 429 : 500);

  const file = await queue.fileFor(finished);
  if (!file?.path) return sendStatus(res, 404);
  serveFile(req, res, file.path, { disposition: "attachment", filename: file.media.filename });
}
