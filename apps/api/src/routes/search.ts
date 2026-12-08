import type { IncomingMessage, ServerResponse } from "node:http";
import { isSearchSource, SEARCH_LIMIT_MAX, type SearchResponse } from "@vpd/shared";
import { config } from "../config.js";
import { isPublicUrl, rateLimit } from "../guard.js";
import { sendJson, sendStatus } from "../http.js";
import { hasInstagramTestCookies, resolvePreview, streamPreview } from "../media/preview.js";
import { cardMeta, search, SearchError, searchStatus } from "../media/search.js";

export async function handleDiscover(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const p = url.pathname;
  if (req.method !== "GET") return false;
  if (p === "/api/search") return await searchRoute(req, res, url), true;
  if (p === "/api/search/meta") {
    if (!rateLimit(req, res, "search-meta", config.rateLimitMax * 6)) return true;
    const meta = await cardMeta(url.searchParams.get("url") ?? "");
    meta ? sendJson(res, 200, meta) : sendStatus(res, 404);
    return true;
  }
  if (p === "/api/search/status") return sendJson(res, 200, searchStatus()), true;
  if (p === "/api/preview/status") {
    sendJson(res, 200, { enabled: config.previewEnabled, instagramTestAccount: hasInstagramTestCookies() });
    return true;
  }
  if (p === "/api/preview" || p === "/api/preview/prepare") {
    if (!config.previewEnabled) return sendStatus(res, 404), true;
    const page = url.searchParams.get("url") ?? "";
    if (!/^https?:\/\//i.test(page) || (config.isPublic && !(await isPublicUrl(page)))) return sendStatus(res, 400), true;
    if (!rateLimit(req, res, "preview", config.rateLimitMax * 3)) return true;
    if (p === "/api/preview") await streamPreview(req, res, page);
    else {
      const r = await resolvePreview(page);
      sendJson(res, r ? 200 : 404, { ok: Boolean(r), vertical: r?.vertical ?? false });
    }
    return true;
  }
  return false;
}

async function searchRoute(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  const source = url.searchParams.get("source") ?? "youtube";
  const limit = Math.min(SEARCH_LIMIT_MAX, Math.max(1, Number(url.searchParams.get("limit")) || 12));
  if (!q) return sendJson(res, 400, { status: "error", error: { code: "error.api.search.empty" } });
  if (!isSearchSource(source)) return sendJson(res, 400, { status: "error", error: { code: "error.api.search.source" } });
  if (!rateLimit(req, res, "search", config.rateLimitMax * 4)) return;
  try {
    const { items, cached } = await search(source, q, limit);
    const body: SearchResponse = { source, query: q, items, cached };
    sendJson(res, 200, body);
  } catch (err) {
    const known = err instanceof SearchError;
    if (!known) console.warn(`[search ${source}]`, err);
    const retryAfterSec = known ? err.retryAfterSec : undefined;
    if (retryAfterSec) res.setHeader("Retry-After", String(retryAfterSec));
    const context = { service: source, detail: known ? err.message : "search failed", ...(retryAfterSec ? { retryAfterSec } : {}) };
    sendJson(res, retryAfterSec ? 503 : 502, { status: "error", error: { code: "error.api.search.failed", context } });
  }
}
