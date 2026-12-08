import { useSyncExternalStore } from "react";
import { COBALT_DEFAULTS, type CobaltRequest, type ResolvedRequest } from "@vpd/shared";

export type Theme = "auto" | "dark" | "light";

export interface AppSettings extends Omit<ResolvedRequest, "url"> {
  theme: Theme;
  reduceMotion: boolean;
  /** download the finished file to this device automatically (cobalt behaviour) */
  autoSave: boolean;
  /** open the queue panel when a download starts */
  openQueueOnStart: boolean;
  subtitleLang?: string;
  youtubeDubLang?: string;
}

const KEY = "vpd_settings_v1";

export const DEFAULT_SETTINGS: AppSettings = {
  ...COBALT_DEFAULTS,
  theme: "auto",
  reduceMotion: false,
  autoSave: true,
  openQueueOnStart: true,
};

function load(): AppSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<AppSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

let state = load();
const listeners = new Set<() => void>();

function applyDocument(s: AppSettings) {
  const dark = s.theme === "dark" || (s.theme === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.reduceMotion = String(s.reduceMotion);
}
applyDocument(state);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyDocument(state));

export function updateSettings(patch: Partial<AppSettings>) {
  state = { ...state, ...patch };
  localStorage.setItem(KEY, JSON.stringify(state));
  applyDocument(state);
  listeners.forEach((l) => l());
}

export function resetSettings() {
  localStorage.removeItem(KEY);
  state = { ...DEFAULT_SETTINGS };
  applyDocument(state);
  listeners.forEach((l) => l());
}

export function getSettings() {
  return state;
}

export function useSettings(): AppSettings {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

/** The cobalt `POST /` body for a url, from the current settings. */
export function buildRequest(url: string, s: AppSettings = state): CobaltRequest {
  const body: CobaltRequest = {
    url,
    downloadMode: s.downloadMode,
    videoQuality: s.videoQuality,
    audioFormat: s.audioFormat,
    audioBitrate: s.audioBitrate,
    filenameStyle: s.filenameStyle,
    disableMetadata: s.disableMetadata,
    alwaysProxy: s.alwaysProxy,
    localProcessing: s.localProcessing,
    youtubeVideoCodec: s.youtubeVideoCodec,
    youtubeVideoContainer: s.youtubeVideoContainer,
    convertGif: s.convertGif,
    allowH265: s.allowH265,
    tiktokFullAudio: s.tiktokFullAudio,
    youtubeBetterAudio: s.youtubeBetterAudio,
    youtubeHLS: s.youtubeHLS,
    cookiesFromBrowser: s.cookiesFromBrowser,
    remuxFragmented: s.remuxFragmented,
  };
  if (s.subtitleLang) body.subtitleLang = s.subtitleLang;
  if (s.youtubeDubLang) body.youtubeDubLang = s.youtubeDubLang;
  return body;
}
