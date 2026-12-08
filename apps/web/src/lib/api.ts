import type {
  CobaltRequest,
  CobaltResponse,
  EnhanceCapabilities,
  EnhanceRequest,
  InstanceInfo,
  Job,
  JobEvent,
  MediaItem,
  VoiceAuditionRequest,
  VoiceCapabilities,
  VoiceClipRequest,
  VoiceMatchRequest,
  VoiceMatchResponse, VoiceStandIn } from "@vpd/shared";

/** Base URL of apps/api (cobalt-compatible). Override with VITE_API_URL. */
export const API_BASE: string =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, "") || `http://${location.hostname}:9000`;

/** Random per-browser id: on public instances the API only shows you your own jobs. Not a secret, not tracking. */
export const CLIENT_ID: string = (() => {
  const key = "vpd_client_id";
  let id = "";
  try {
    id = localStorage.getItem(key) ?? "";
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
      id = crypto.randomUUID().replace(/-/g, "");
      localStorage.setItem(key, id);
    }
  } catch {
    id = crypto.randomUUID().replace(/-/g, "");
  }
  return id;
})();
const CLIENT = { "X-VPD-Client": CLIENT_ID };

async function json<T>(res: Response): Promise<T> {
  if (!res.ok && res.headers.get("content-type")?.includes("application/json") !== true) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

// ---------- cobalt API ----------

export async function getInstanceInfo(): Promise<InstanceInfo> {
  return json(await fetch(`${API_BASE}/`, { headers: { Accept: "application/json" } }));
}

/** `POST /` — never throws; network failures become error.api.unreachable. */
export async function requestMedia(body: CobaltRequest): Promise<CobaltResponse> {
  try {
    const res = await fetch(`${API_BASE}/`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...CLIENT },
      body: JSON.stringify(body),
    });
    return (await res.json()) as CobaltResponse;
  } catch {
    return { status: "error", error: { code: "error.api.unreachable" } };
  }
}

// ---------- processing queue (extension) ----------

export async function startTunnelJob(tunnelId: string): Promise<Job> {
  return json(await fetch(`${API_BASE}/api/tunnels/${encodeURIComponent(tunnelId)}/start`, { method: "POST", headers: CLIENT }));
}

export async function cancelJob(id: string): Promise<void> {
  await fetch(`${API_BASE}/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", headers: CLIENT });
}

export async function removeJob(id: string): Promise<void> {
  await fetch(`${API_BASE}/api/jobs/${encodeURIComponent(id)}`, { method: "DELETE", headers: CLIENT });
}

/** Live queue via Server-Sent Events. Returns an unsubscribe function. */
export function subscribeJobs(onEvent: (e: JobEvent) => void, onStatus?: (connected: boolean) => void): () => void {
  const es = new EventSource(`${API_BASE}/api/jobs/events?client=${CLIENT_ID}`);
  es.onopen = () => onStatus?.(true);
  es.onerror = () => onStatus?.(false);
  es.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data) as JobEvent);
    } catch {
      /* ignore malformed frame */
    }
  };
  return () => es.close();
}

// ---------- upscaler (extension) ----------

export async function getEnhanceCapabilities(): Promise<EnhanceCapabilities | null> {
  try {
    const res = await fetch(`${API_BASE}/api/enhance/capabilities`);
    return res.ok ? ((await res.json()) as EnhanceCapabilities) : null;
  } catch {
    return null;
  }
}

/** Queues an upscale; resolves to the job, or an error code (error.enhance.* / error.api.unreachable). */
export async function enhanceMedia(id: string, body: EnhanceRequest): Promise<{ job: Job } | { error: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/media/${encodeURIComponent(id)}/enhance`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as Job | { error?: { code?: string } };
    if (res.ok) return { job: data as Job };
    return { error: (data as { error?: { code?: string } }).error?.code ?? "error.enhance.failed" };
  } catch {
    return { error: "error.api.unreachable" };
  }
}

// ---------- library (extension) ----------

export interface MediaListPage {
  items: MediaItem[];
  total: number;
  totalAll: number;
  maxItems: number;
  maxUploadBytes: number;
}

export async function listMediaPage(opts: { query?: string; limit?: number; offset?: number } = {}): Promise<MediaListPage> {
  const params = new URLSearchParams();
  if (opts.query) params.set("q", opts.query);
  if (opts.limit) params.set("limit", String(opts.limit));
  if (opts.offset) params.set("offset", String(opts.offset));
  const qs = params.toString() ? `?${params.toString()}` : "";
  const data = await json<Partial<MediaListPage> & { items: MediaItem[] }>(await fetch(`${API_BASE}/api/media${qs}`));
  return {
    items: data.items ?? [],
    total: data.total ?? data.items?.length ?? 0,
    totalAll: data.totalAll ?? data.total ?? data.items?.length ?? 0,
    maxItems: data.maxItems ?? 200,
    maxUploadBytes: data.maxUploadBytes ?? 2 * 1024 * 1024 * 1024,
  };
}

export async function listMedia(query = ""): Promise<MediaItem[]> {
  const page = await listMediaPage({ query });
  return page.items;
}

export async function getMedia(id: string): Promise<MediaItem | null> {
  const res = await fetch(`${API_BASE}/api/media/${encodeURIComponent(id)}`);
  return res.ok ? ((await res.json()) as MediaItem) : null;
}

/** Range-capable stream URL, use directly as <video src>. */
export const mediaStreamUrl = (id: string) => `${API_BASE}/api/media/${encodeURIComponent(id)}/stream`;

/** Same file as an attachment download. */
export const mediaDownloadUrl = (id: string) => `${API_BASE}/api/media/${encodeURIComponent(id)}/stream?download=1`;

/** Cached 320px JPEG video frame thumbnail URL. */
export const mediaThumbUrl = (id: string) => `${API_BASE}/api/media/${encodeURIComponent(id)}/thumb`;

export interface ImportMediaOptions {
  title?: string;
  tags?: string[];
  notes?: string;
  stripMetadata?: boolean;
  autoRemux?: boolean;
}

/** Imports a local file from the user's PC into the media library + catalog DB. */
export async function importMedia(file: File, opts: ImportMediaOptions = {}): Promise<MediaItem> {
  const headers: Record<string, string> = {
    "Content-Type": "application/octet-stream",
    "x-filename": encodeURIComponent(file.name),
  };
  if (opts.title?.trim()) headers["x-title"] = encodeURIComponent(opts.title.trim());
  if (opts.tags && opts.tags.length > 0) headers["x-tags"] = encodeURIComponent(opts.tags.join(","));
  if (opts.notes?.trim()) headers["x-notes"] = encodeURIComponent(opts.notes.trim());
  if (opts.stripMetadata) headers["x-strip-metadata"] = "1";
  if (opts.autoRemux === false) headers["x-remux"] = "0";

  const res = await fetch(`${API_BASE}/api/media/import`, {
    method: "POST",
    headers,
    body: file,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
    throw new Error(err?.error?.code ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as MediaItem;
}

export async function updateMedia(id: string, patch: { resumeSec?: number; tags?: string[]; notes?: string | null }) {
  await fetch(`${API_BASE}/api/media/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

/** Deletes the catalog row AND the file on disk. */
export async function deleteMedia(id: string) {
  await fetch(`${API_BASE}/api/media/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ---------- ElevenLabs voice finder (extension) ----------

export async function getVoiceCapabilities(): Promise<VoiceCapabilities | null> {
  try {
    const res = await fetch(`${API_BASE}/api/voice/capabilities`);
    return res.ok ? ((await res.json()) as VoiceCapabilities) : null;
  } catch {
    return null;
  }
}

export async function extractVoiceSample(
  id: string,
  body: VoiceClipRequest,
): Promise<{ blob: Blob; filename: string } | { error: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/media/${encodeURIComponent(id)}/voice-sample`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
      return { error: err?.error?.code ?? "error.voice.clip_failed" };
    }
    const cd = res.headers.get("content-disposition") ?? "";
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    const filename = star ? decodeURIComponent(star[1]) : "voice-sample.mp3";
    return { blob: await res.blob(), filename };
  } catch {
    return { error: "error.api.unreachable" };
  }
}

export async function matchElevenLabsVoice(
  id: string,
  body: VoiceMatchRequest,
  byokApiKey?: string,
): Promise<{ data: VoiceMatchResponse } | { error: string }> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (byokApiKey?.trim()) headers["x-elevenlabs-key"] = byokApiKey.trim();
    const res = await fetch(`${API_BASE}/api/media/${encodeURIComponent(id)}/voice-match`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as VoiceMatchResponse | { error?: { code?: string } } | null;
    if (res.ok && data && "voices" in data) return { data };
    return { error: (data as { error?: { code?: string } } | null)?.error?.code ?? "error.voice.upstream_failed" };
  } catch {
    return { error: "error.api.unreachable" };
  }
}

export async function auditionElevenLabsVoice(
  body: VoiceAuditionRequest,
  byokApiKey?: string,
): Promise<{ blob: Blob; standIn: VoiceStandIn | null } | { error: string; detail?: string }> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (byokApiKey?.trim()) headers["x-elevenlabs-key"] = byokApiKey.trim();
    const res = await fetch(`${API_BASE}/api/voice/audition`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => null)) as { error?: { code?: string; context?: { detail?: string } } } | null;
      return { error: err?.error?.code ?? "error.voice.upstream_failed", detail: err?.error?.context?.detail };
    }
    const raw = res.headers.get("x-voice-stand-in");
    let standIn: VoiceStandIn | null = null;
    try {
      standIn = raw ? (JSON.parse(decodeURIComponent(raw)) as VoiceStandIn) : null;
    } catch {
      standIn = null;
    }
    return { blob: await res.blob(), standIn };
  } catch {
    return { error: "error.api.unreachable" };
  }
}

// ---------- remux tool (extension) ----------

export interface ProbeSummary {
  majorBrand: string | null;
  fragmented: boolean;
  durationSec: number | null;
  sizeBytes: number;
  videoCodec: string | null;
  audioCodec: string | null;
}

export interface RemuxResult {
  blob: Blob;
  filename: string;
  before: ProbeSummary | null;
  after: ProbeSummary | null;
}

/** Uploads a local file, gets back a losslessly remuxed copy (ffmpeg -c copy +faststart). */
export async function remuxFile(file: File, opts: { stripMetadata?: boolean } = {}): Promise<RemuxResult> {
  const res = await fetch(`${API_BASE}/api/remux`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "x-filename": encodeURIComponent(file.name),
      ...CLIENT,
      ...(opts.stripMetadata ? { "x-strip-metadata": "1" } : {}),
    },
    body: file,
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
    throw new Error(err?.error?.code ?? `HTTP ${res.status}`);
  }
  const parse = (h: string | null) => {
    try {
      return h ? (JSON.parse(decodeURIComponent(h)) as ProbeSummary) : null;
    } catch {
      return null;
    }
  };
  const cd = res.headers.get("content-disposition") ?? "";
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const filename = star ? decodeURIComponent(star[1]) : file.name;
  return { blob: await res.blob(), filename, before: parse(res.headers.get("x-probe-before")), after: parse(res.headers.get("x-probe-after")) };
}

// ---------- helpers ----------

export function formatBytes(n: number | null | undefined): string {
  if (!n || n <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return "0:00";
  const t = Math.floor(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

/** Triggers a browser download for a URL or Blob. */
export function saveToDevice(source: string | Blob, filename?: string) {
  const href = typeof source === "string" ? source : URL.createObjectURL(source);
  const a = document.createElement("a");
  a.href = href;
  if (filename) a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (typeof source !== "string") setTimeout(() => URL.revokeObjectURL(href), 30_000);
}
