/** Keyword search across sites (`GET /api/search`). One source per request, so the UI fills in as each answers. */
export const SEARCH_SOURCES = ["youtube", "tiktok", "instagram", "dailymotion", "soundcloud"] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

export interface SearchResult {
  source: SearchSource;
  url: string;
  title: string;
  thumb: string | null;
  durationSec: number | null;
  uploader: string | null;
  views: number | null;
  vertical: boolean;
}

export interface SearchResponse {
  source: SearchSource;
  query: string;
  items: SearchResult[];
  cached: boolean;
}

export const SEARCH_LIMIT_MAX = 24;

export const SEARCH_ERRORS = {
  "error.api.search.empty": "type something to search for.",
  "error.api.search.source": "that search source isn't supported.",
  "error.api.search.failed": "this site's search didn't answer. try again in a bit.",
} as const;

export function isSearchSource(v: unknown): v is SearchSource {
  return typeof v === "string" && (SEARCH_SOURCES as readonly string[]).includes(v);
}

/** True when the omnibox text is a link to download rather than words to search. */
export function looksLikeUrl(text: string): boolean {
  const t = text.trim();
  if (!t || /\s/.test(t)) return false;
  if (/^https?:\/\//i.test(t)) return true;
  return /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(t);
}
