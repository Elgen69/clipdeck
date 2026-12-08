import { API_BASE } from "../../lib/api";

export type SuggestionReason =
  | "same channel"
  | "up next"
  | "next part"
  | "popular"
  | "in library"
  | "cross-site"
  | "related"
  | "search";

export type SuggestionScope = "smart" | "channel" | "all";

export interface SuggestionItem {
  id: string;
  url: string;
  title: string;
  platform: string;
  uploader: string | null;
  thumb: string | null;
  durationSec: number | null;
  views: number | null;
  vertical?: boolean;
  reason: SuggestionReason;
  score: number;
  libraryMediaId?: string;
}

export interface SuggestionContext {
  title: string;
  platform: string;
  sourceUrl?: string | null;
  extractorId?: string | null;
  uploader?: string | null;
  filename?: string | null;
  currentMediaId?: string | null;
  durationSec?: number | null;
  vertical?: boolean;
}

export interface SuggestionPageResult {
  items: SuggestionItem[];
  page: number;
  hasMore: boolean;
  total: number;
  scope: SuggestionScope;
  resolvedChannel: string | null;
  resolvedPlatform: string;
}

const TASTE_KEY = "clipdeck_local_taste_v1";

export function recordLocalTaste(uploader: string | null | undefined): void {
  const clean = uploader?.trim();
  if (!clean || clean.length < 2) return;
  try {
    const raw = localStorage.getItem(TASTE_KEY);
    const map: Record<string, number> = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const key = clean.toLowerCase();
    map[key] = Math.min(20, (map[key] ?? 0) + 1);
    const trimmed = Object.fromEntries(
      Object.entries(map)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 25),
    );
    localStorage.setItem(TASTE_KEY, JSON.stringify(trimmed));
  } catch {
    return;
  }
}

function readTopLocalChannels(): string[] {
  try {
    const raw = localStorage.getItem(TASTE_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, number>;
    return Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([k]) => k);
  } catch {
    return [];
  }
}

export async function getSuggestionsPage(
  ctx: SuggestionContext,
  options: { page?: number; query?: string; scope?: SuggestionScope; signal?: AbortSignal } = {},
): Promise<SuggestionPageResult> {
  const page = Math.max(1, options.page ?? 1);
  const scope: SuggestionScope = options.scope ?? "smart";
  const query = (options.query ?? "").trim();

  const params = new URLSearchParams({
    title: ctx.title,
    platform: ctx.platform || "local",
    page: String(page),
    scope,
  });
  if (ctx.sourceUrl) params.set("url", ctx.sourceUrl);
  if (ctx.extractorId) params.set("extractorId", ctx.extractorId);
  if (ctx.uploader) params.set("uploader", ctx.uploader);
  if (ctx.filename) params.set("filename", ctx.filename);
  if (ctx.currentMediaId) params.set("currentMediaId", ctx.currentMediaId);
  if (ctx.durationSec && Number.isFinite(ctx.durationSec) && ctx.durationSec > 0) {
    params.set("durationSec", String(Math.round(ctx.durationSec)));
  }
  if (ctx.vertical) params.set("vertical", "1");
  if (query) params.set("q", query);

  const prefer = readTopLocalChannels();
  if (prefer.length > 0) params.set("prefer", prefer.join(","));

  const res = await fetch(`${API_BASE}/api/suggestions?${params.toString()}`, {
    headers: { Accept: "application/json" },
    signal: options.signal,
  });

  if (!res.ok) {
    return {
      items: [],
      page,
      hasMore: false,
      total: 0,
      scope,
      resolvedChannel: ctx.uploader ?? null,
      resolvedPlatform: ctx.platform,
    };
  }

  return (await res.json()) as SuggestionPageResult;
}

export function formatViews(views: number | null): string {
  if (!views || views <= 0) return "";
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1)}K views`;
  return `${views} views`;
}
