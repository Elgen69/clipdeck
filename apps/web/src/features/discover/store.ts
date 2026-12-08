import { useSyncExternalStore } from "react";
import { errorMessage, SEARCH_SOURCES, type PickerResponse, type SearchResult, type SearchSource } from "@vpd/shared";
import { requestMedia, searchCardMeta, searchSite } from "../../lib/api";
import { buildRequest, type AppSettings } from "../../lib/settings";
import { tunnelIdFromUrl } from "../queue/QueueContext";
import type { Seed } from "./seeds";

export type Tab = "all" | SearchSource;
export interface SourceState {
  status: "idle" | "loading" | "done" | "error";
  items: SearchResult[];
  error?: string;
}
export interface SearchState {
  query: string;
  tab: Tab;
  sources: Record<SearchSource, SourceState>;
}

const KEY = "vpd_search_v1";
const HISTORY_KEY = "vpd_search_history_v1";
const SHELF_KEY = "vpd_foryou_v1";
const SHELF_TTL = 6 * 3600_000;

const empty = (): Record<SearchSource, SourceState> =>
  Object.fromEntries(SEARCH_SOURCES.map((s) => [s, { status: "idle", items: [] }])) as unknown as Record<SearchSource, SourceState>;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
  }
}

let state: SearchState = (() => {
  const saved = read<SearchState | null>(KEY, null);
  if (!saved?.query) return { query: "", tab: "all", sources: empty() };
  const sources = empty();
  for (const s of SEARCH_SOURCES) {
    const prev = saved.sources?.[s];
    if (prev) sources[s] = prev.status === "loading" ? { status: "error", items: prev.items, error: "interrupted, search again" } : prev;
  }
  return { query: saved.query, tab: saved.tab ?? "all", sources };
})();
let history: string[] = read<string[]>(HISTORY_KEY, []);
const listeners = new Set<() => void>();

function set(next: SearchState) {
  state = next;
  write(KEY, state);
  listeners.forEach((l) => l());
}
function patchSource(source: SearchSource, patch: Partial<SourceState>) {
  set({ ...state, sources: { ...state.sources, [source]: { ...state.sources[source], ...patch } } });
}

export function useSearchState(): SearchState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
export const searchHistory = () => history;

let controller: AbortController | null = null;

export function runSearch(raw: string) {
  const query = raw.trim().replace(/\s+/g, " ");
  if (!query) return;
  controller?.abort();
  const ac = (controller = new AbortController());
  history = [query, ...history.filter((h) => h.toLowerCase() !== query.toLowerCase())].slice(0, 12);
  write(HISTORY_KEY, history);

  const sources = empty();
  for (const s of SEARCH_SOURCES) sources[s] = { status: "loading", items: [] };
  set({ query, tab: state.query === query ? state.tab : "all", sources });

  for (const source of SEARCH_SOURCES) {
    searchSite(source, query, 12, ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        patchSource(source, { status: "done", items: res.items });
        if (source === "tiktok" || source === "instagram") fillCovers(source, res.items, ac.signal);
      })
      .catch((err: Error) => {
        if (!ac.signal.aborted) patchSource(source, { status: "error", error: err.message });
      });
  }
}

export function retrySource(source: SearchSource) {
  const ac = controller ?? (controller = new AbortController());
  patchSource(source, { status: "loading", error: undefined });
  searchSite(source, state.query, 12, ac.signal)
    .then((res) => patchSource(source, { status: "done", items: res.items }))
    .catch((err: Error) => !ac.signal.aborted && patchSource(source, { status: "error", error: err.message }));
}

export const setTab = (tab: Tab) => set({ ...state, tab });

export function clearSearch() {
  controller?.abort();
  set({ query: "", tab: "all", sources: empty() });
}

async function fillCovers(source: SearchSource, items: SearchResult[], signal: AbortSignal) {
  const todo = items.map((i) => i.url);
  const worker = async () => {
    for (let url = todo.shift(); url; url = todo.shift()) {
      const meta = await searchCardMeta(url, signal);
      if (signal.aborted) return;
      if (!meta) continue;
      const cur = state.sources[source];
      patchSource(source, {
        items: cur.items.map((i) =>
          i.url === url
            ? { ...i, thumb: meta.thumb ?? i.thumb, title: meta.title || i.title, durationSec: meta.durationSec ?? i.durationSec, uploader: meta.uploader ?? i.uploader }
            : i,
        ),
      });
    }
  };
  await Promise.all([worker(), worker()]);
}

type ShelfCache = Record<string, { at: number; items: SearchResult[] }>;
const shelfKey = (seed: Seed) => `${seed.source}:${seed.query.toLowerCase()}`;

export function cachedShelf(seed: Seed): SearchResult[] | null {
  const hit = read<ShelfCache>(SHELF_KEY, {})[shelfKey(seed)];
  return hit && Date.now() - hit.at < SHELF_TTL ? hit.items : null;
}

export async function loadShelf(seed: Seed, signal?: AbortSignal): Promise<SearchResult[]> {
  const hit = cachedShelf(seed);
  if (hit) return hit;
  const res = await searchSite(seed.source, seed.query, 12, signal);
  const all = read<ShelfCache>(SHELF_KEY, {});
  all[shelfKey(seed)] = { at: Date.now(), items: res.items };
  const trimmed = Object.fromEntries(Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 24));
  write(SHELF_KEY, trimmed);
  return res.items;
}

export type SaveStatus = { state: "saving" } | { state: "queued" } | { state: "error"; message: string };
let saves: Record<string, SaveStatus> = {};
const saveListeners = new Set<() => void>();
const setSave = (url: string, s: SaveStatus) => {
  saves = { ...saves, [url]: s };
  saveListeners.forEach((l) => l());
};

export function useSaveStatus(url: string): SaveStatus | undefined {
  return useSyncExternalStore(
    (cb) => {
      saveListeners.add(cb);
      return () => saveListeners.delete(cb);
    },
    () => saves[url],
  );
}

export async function saveResult(
  url: string,
  settings: AppSettings,
  track: (id: string) => void,
  onPicker: (p: PickerResponse) => void,
) {
  if (saves[url]?.state === "saving") return;
  setSave(url, { state: "saving" });
  const res = await requestMedia(buildRequest(url, settings));
  if (res.status === "tunnel" || res.status === "redirect") {
    const id = tunnelIdFromUrl(res.url);
    if (id) track(id);
    setSave(url, { state: "queued" });
  } else if (res.status === "picker") {
    setSave(url, { state: "queued" });
    onPicker(res);
  } else if (res.status === "error") {
    setSave(url, { state: "error", message: errorMessage(res.error.code) });
  } else {
    setSave(url, { state: "error", message: "unexpected response" });
  }
}
