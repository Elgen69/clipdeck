import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  VoiceStandIn,
  MediaItem,
  VoiceAuditionRequest,
  VoiceClipRequest,
  VoiceErrorCode,
  VoiceMatchItem,
  VoiceMatchRequest,
  VoiceMatchResponse,
} from "@vpd/shared";
import { config, tmpDir } from "../config.js";
import { stores } from "../storage/adapters.js";
import { extractVoiceClip } from "./ffmpeg.js";

const ELEVENLABS_API = "https://api.elevenlabs.io/v1";

interface CachedClip {
  buf: Buffer;
  exp: number;
}
const clipCache = new Map<string, CachedClip>();
const CLIP_TTL_MS = 15 * 60_000;
const MAX_CACHED_CLIPS = 32;

function cacheClip(buf: Buffer): string {
  const now = Date.now();
  for (const [k, v] of clipCache) if (v.exp < now) clipCache.delete(k);
  if (clipCache.size >= MAX_CACHED_CLIPS) {
    const oldest = clipCache.keys().next().value;
    if (oldest) clipCache.delete(oldest);
  }
  const id = crypto.randomBytes(10).toString("base64url");
  clipCache.set(id, { buf, exp: now + CLIP_TTL_MS });
  return id;
}

export function getCachedClip(id: string): Buffer | null {
  const hit = clipCache.get(id);
  if (!hit) return null;
  if (hit.exp < Date.now()) {
    clipCache.delete(id);
    return null;
  }
  return hit.buf;
}

export type VoiceSampleResult =
  | { ok: true; file: string; filename: string; cleanup: () => void }
  | { ok: false; status: number; code: VoiceErrorCode };

export type VoiceMatchResult =
  | { ok: true; data: VoiceMatchResponse }
  | { ok: false; status: number; code: VoiceErrorCode };

export type VoiceAuditionResult =
  | { ok: true; audio: Buffer; standIn?: VoiceStandIn }
  | { ok: false; status: number; code: VoiceErrorCode; detail?: string };

function clampWindow(media: MediaItem, req: VoiceClipRequest): { startSec: number; durationSec: number } {
  const rawStart = typeof req.startSec === "number" && Number.isFinite(req.startSec) ? Math.max(0, req.startSec) : 0;
  const rawDur = typeof req.durationSec === "number" && Number.isFinite(req.durationSec) ? req.durationSec : 15;
  const durationSec = Math.min(30, Math.max(5, rawDur));
  if (media.durationSec && media.durationSec > 0) {
    const startSec = rawStart >= media.durationSec - 2 ? Math.max(0, media.durationSec - durationSec) : rawStart;
    return {
      startSec: Math.round(startSec * 10) / 10,
      durationSec: Math.min(durationSec, Math.max(5, Math.ceil(media.durationSec - startSec))),
    };
  }
  return { startSec: Math.round(rawStart * 10) / 10, durationSec };
}

export async function createVoiceSample(media: MediaItem, req: VoiceClipRequest): Promise<VoiceSampleResult> {
  if (!media.audioCodec && media.width && media.height) {
    return { ok: false, status: 400, code: "error.voice.no_audio" };
  }
  const src = stores.storage.localPath(media.storageKey);
  if (!src || !fs.existsSync(src)) {
    return { ok: false, status: 404, code: "error.voice.no_audio" };
  }

  const { startSec, durationSec } = clampWindow(media, req);
  const id = crypto.randomBytes(8).toString("hex");
  const out = path.join(tmpDir, `voice-${id}.mp3`);
  const cleanup = () => fs.rmSync(out, { force: true });

  const ok = await extractVoiceClip(src, out, {
    startSec,
    durationSec,
    cleanLocal: req.cleanLocal !== false,
  });
  if (!ok) {
    cleanup();
    return { ok: false, status: 422, code: "error.voice.clip_failed" };
  }

  const base = media.filename.replace(/\.[^.]+$/, "");
  const filename = `${base} (voice ${Math.floor(startSec)}s-${Math.floor(startSec + durationSec)}s).mp3`;
  return { ok: true, file: out, filename, cleanup };
}

async function isolateWithElevenLabs(audioBytes: Buffer, apiKey: string): Promise<Buffer | null> {
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(audioBytes)], { type: "audio/mpeg" }), "sample.mp3");
  const res = await fetch(`${ELEVENLABS_API}/audio-isolation`, {
    method: "POST",
    headers: { "xi-api-key": apiKey },
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) return null;
  return Buffer.from(await res.arrayBuffer());
}

async function transcribeWithElevenLabs(
  audioBytes: Buffer,
  apiKey: string,
): Promise<{ text: string; languageCode: string | null } | null> {
  for (const modelId of ["scribe_v2", "scribe_v1"]) {
    try {
      const form = new FormData();
      form.append("model_id", modelId);
      form.append("file", new Blob([new Uint8Array(audioBytes)], { type: "audio/mpeg" }), "sample.mp3");
      const res = await fetch(`${ELEVENLABS_API}/speech-to-text`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, Accept: "application/json" },
        body: form,
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { text?: string; language_code?: string };
      const text = (data.text ?? "").replace(/\s+/g, " ").trim();
      if (text) return { text, languageCode: data.language_code ?? null };
    } catch {
    }
  }
  return null;
}

interface RawElevenVoice {
  voice_id?: string;
  name?: string;
  category?: string;
  preview_url?: string;
  description?: string;
  accent?: string;
  gender?: string;
  age?: string;
  use_case?: string;
  labels?: Record<string, string>;
  verified_languages?: { language?: string }[];
}

function mapVoice(v: RawElevenVoice, tier: "strict" | "close"): VoiceMatchItem {
  const labels = v.labels ?? {};
  const langs = Array.isArray(v.verified_languages)
    ? [...new Set(v.verified_languages.map((l) => l.language).filter((x): x is string => Boolean(x)))]
    : [];
  return {
    voiceId: String(v.voice_id ?? ""),
    name: String(v.name ?? "unnamed voice"),
    category: v.category ?? null,
    previewUrl: v.preview_url ?? null,
    accent: v.accent ?? labels.accent ?? null,
    gender: v.gender ?? labels.gender ?? null,
    age: v.age ?? labels.age ?? null,
    useCase: v.use_case ?? labels.use_case ?? null,
    description: v.description ?? null,
    languages: langs,
    matchTier: tier,
  };
}

async function querySimilarVoices(
  audioBuf: Buffer,
  apiKey: string,
  req: VoiceMatchRequest,
  threshold?: number,
): Promise<{ status: number; voices: RawElevenVoice[]; totalCount: number }> {
  const form = new FormData();
  form.append("audio_file", new Blob([new Uint8Array(audioBuf)], { type: "audio/mpeg" }), "sample.mp3");
  const topK = typeof req.topK === "number" && Number.isFinite(req.topK) ? Math.min(25, Math.max(1, Math.floor(req.topK))) : 8;
  form.append("top_k", String(topK));
  if (typeof threshold === "number" && Number.isFinite(threshold)) {
    form.append("similarity_threshold", String(Math.min(2, Math.max(0, threshold))));
  }
  if (req.category && ["professional", "famous", "high_quality"].includes(req.category)) {
    form.append("category", req.category);
  }
  if (req.gender && req.gender.trim()) form.append("gender", req.gender.trim());
  if (req.age && req.age.trim()) form.append("age", req.age.trim());

  const res = await fetch(`${ELEVENLABS_API}/similar-voices`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, Accept: "application/json" },
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) return { status: res.status, voices: [], totalCount: 0 };
  const raw = (await res.json()) as { voices?: RawElevenVoice[]; total_count?: number };
  return {
    status: 200,
    voices: Array.isArray(raw.voices) ? raw.voices : [],
    totalCount: typeof raw.total_count === "number" ? raw.total_count : 0,
  };
}

export async function matchElevenLabsVoice(
  media: MediaItem,
  req: VoiceMatchRequest,
  byokHeader?: string,
): Promise<VoiceMatchResult> {
  const apiKey = (byokHeader ?? "").trim() || config.elevenlabsApiKey;
  if (!apiKey) {
    return { ok: false, status: 401, code: "error.voice.missing_key" };
  }

  const { startSec, durationSec } = clampWindow(media, req);
  const sample = await createVoiceSample(media, req);
  if (!sample.ok) return sample;

  const stepsRun: string[] = [`extracted ${durationSec}s speech clip at ${Math.floor(startSec)}s`];

  try {
    let audioBuf: Buffer = fs.readFileSync(sample.file);
    let isolated = false;
    if (req.isolateAudio) {
      const cleaned = await isolateWithElevenLabs(audioBuf, apiKey);
      if (cleaned && cleaned.length > 500) {
        audioBuf = cleaned;
        isolated = true;
        stepsRun.push("isolated vocals (stripped background music/sfx)");
      } else {
        stepsRun.push("audio isolation skipped (fallback to local vocal cleanup)");
      }
    }

    const clipId = cacheClip(audioBuf);
    const sampleUrl = `/api/voice/clips/${clipId}`;

    const wantTranscribe = req.transcribe !== false;
    const strictThreshold =
      typeof req.similarityThreshold === "number" && Number.isFinite(req.similarityThreshold)
        ? req.similarityThreshold
        : 0.7;

    const [stt, pass1] = await Promise.all([
      wantTranscribe ? transcribeWithElevenLabs(audioBuf, apiKey) : Promise.resolve(null),
      querySimilarVoices(audioBuf, apiKey, req, strictThreshold),
    ]);

    if (pass1.status === 401 || pass1.status === 403) {
      return { ok: false, status: 401, code: "error.voice.invalid_key" };
    }
    if (pass1.status === 429) {
      return { ok: false, status: 429, code: "error.voice.rate_limited" };
    }
    if (pass1.status !== 200) {
      return { ok: false, status: 502, code: "error.voice.upstream_failed" };
    }

    if (stt?.text) {
      stepsRun.push(`transcribed clip (${stt.languageCode ?? "auto"})`);
    } else if (wantTranscribe) {
      stepsRun.push("transcription unavailable (you can type words manually to audition)");
    }

    const byId = new Map<string, VoiceMatchItem>();
    for (const v of pass1.voices) {
      const mapped = mapVoice(v, "strict");
      if (mapped.voiceId) byId.set(mapped.voiceId, mapped);
    }
    stepsRun.push(`strict voice match (threshold ${strictThreshold}): ${byId.size} hit(s)`);

    let totalCount = pass1.totalCount;
    if (byId.size < 3 && req.similarityThreshold === undefined) {
      const pass2 = await querySimilarVoices(audioBuf, apiKey, req, undefined);
      if (pass2.status === 200) {
        totalCount = Math.max(totalCount, pass2.totalCount);
        let added = 0;
        for (const v of pass2.voices) {
          const mapped = mapVoice(v, "close");
          if (mapped.voiceId && !byId.has(mapped.voiceId)) {
            byId.set(mapped.voiceId, mapped);
            added++;
          }
        }
        stepsRun.push(`widened library search: +${added} close candidate(s)`);
      }
    }

    const voices = [...byId.values()].slice(0, req.topK ?? 8);
    return {
      ok: true,
      data: {
        voices,
        totalCount: Math.max(totalCount, voices.length),
        isolated,
        startSec,
        clipDurationSec: durationSec,
        sampleUrl,
        transcript: stt?.text ?? "",
        languageCode: stt?.languageCode ?? null,
        stepsRun,
      },
    };
  } catch {
    return { ok: false, status: 502, code: "error.voice.upstream_failed" };
  } finally {
    sample.cleanup();
  }
}

interface Premade {
  voiceId: string;
  name: string;
  labels: Record<string, string>;
  description: string;
}
const premadeCache = new Map<string, { at: number; voices: Premade[] }>();

async function premadeVoices(apiKey: string): Promise<Premade[]> {
  const cacheKey = apiKey.slice(-12);
  const hit = premadeCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.voices;
  const res = await fetch(`${ELEVENLABS_API}/voices`, { headers: { "xi-api-key": apiKey }, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return [];
  const data = (await res.json()) as { voices?: { voice_id: string; name: string; category?: string; labels?: Record<string, string>; description?: string }[] };
  const voices = (data.voices ?? [])
    .filter((v) => v.category === "premade")
    .map((v) => ({ voiceId: v.voice_id, name: v.name, labels: v.labels ?? {}, description: `${v.description ?? ""} ${v.name}`.toLowerCase() }))
    .sort((a, b) => a.name.localeCompare(b.name));
  premadeCache.set(cacheKey, { at: Date.now(), voices });
  return voices;
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[_-]+/g, " ").trim();

export function pickStandIn(hints: VoiceAuditionRequest["hints"], voices: Premade[]): Premade | null {
  if (!voices.length) return null;
  const words = new Set(norm(hints?.description).split(/\W+/).filter((w) => w.length > 3));
  let best: Premade | null = null;
  let bestScore = -1;
  for (const v of voices) {
    let score = 0;
    if (hints?.gender && norm(v.labels.gender) === norm(hints.gender)) score += 8;
    if (hints?.accent && norm(v.labels.accent).includes(norm(hints.accent))) score += 4;
    if (hints?.age && norm(v.labels.age) === norm(hints.age)) score += 3;
    if (hints?.useCase && norm(v.labels.use_case) === norm(hints.useCase)) score += 2;
    for (const w of words) if (v.description.includes(w)) score += 1;
    if (score > bestScore) {
      best = v;
      bestScore = score;
    }
  }
  return best;
}

export async function auditionElevenLabsVoice(
  req: VoiceAuditionRequest,
  byokHeader?: string,
): Promise<VoiceAuditionResult> {
  const first = await speakOnce(req, req.voiceId, byokHeader);
  if (first.ok || req.allowStandIn === false) return first;
  if (first.code !== "error.voice.paid_plan_required" && first.code !== "error.voice.voice_not_in_account") return first;
  const apiKey = (byokHeader ?? "").trim() || config.elevenlabsApiKey;
  const standIn = pickStandIn(req.hints, await premadeVoices(apiKey).catch(() => []));
  if (!standIn) return first;
  const second = await speakOnce(req, standIn.voiceId, byokHeader);
  if (!second.ok) return first;
  return { ...second, standIn: { voiceId: standIn.voiceId, name: standIn.name, reason: first.code } };
}

const TTS_CONCURRENCY = 2;
let ttsActive = 0;
const ttsWaiting: (() => void)[] = [];
async function withTtsSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (ttsActive >= TTS_CONCURRENCY) await new Promise<void>((r) => ttsWaiting.push(r));
  ttsActive++;
  try {
    return await fn();
  } finally {
    ttsActive--;
    ttsWaiting.shift()?.();
  }
}

async function speakOnce(req: VoiceAuditionRequest, voiceIdIn: string, byokHeader?: string): Promise<VoiceAuditionResult> {
  for (let attempt = 0; ; attempt++) {
    const r = await withTtsSlot(() => speakRaw(req, voiceIdIn, byokHeader));
    if (r.ok || r.code !== "error.voice.rate_limited" || attempt >= 3) return r;
    await new Promise((res) => setTimeout(res, 1200 * (attempt + 1)));
  }
}

async function speakRaw(
  req: VoiceAuditionRequest,
  voiceIdIn: string,
  byokHeader?: string,
): Promise<VoiceAuditionResult> {
  const apiKey = (byokHeader ?? "").trim() || config.elevenlabsApiKey;
  if (!apiKey) {
    return { ok: false, status: 401, code: "error.voice.missing_key" };
  }
  const voiceId = (voiceIdIn ?? "").trim();
  const text = (req.text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  if (!voiceId || !text || !/^[a-zA-Z0-9_-]{4,64}$/.test(voiceId)) {
    return { ok: false, status: 400, code: "error.voice.invalid_audition" };
  }

  try {
    const res = await fetch(`${ELEVENLABS_API}/text-to-speech/${encodeURIComponent(voiceId)}`, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: req.modelId || "eleven_flash_v2_5",
        voice_settings: { stability: 0.5, similarity_boost: 0.75 },
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 401, code: "error.voice.invalid_key" };
    }
    if (res.status === 429) {
      return { ok: false, status: 429, code: "error.voice.rate_limited" };
    }
    if (res.status === 402) return { ok: false, status: 402, code: "error.voice.paid_plan_required" };
    if (res.status === 404) return { ok: false, status: 404, code: "error.voice.voice_not_in_account" };
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      let detail = `HTTP ${res.status}`;
      try {
        const d = JSON.parse(body) as { detail?: { message?: string; code?: string } | string };
        detail = typeof d.detail === "string" ? d.detail : d.detail?.message ?? d.detail?.code ?? detail;
      } catch {
      }
      console.warn(`[voice] tts ${voiceIdIn} → ${res.status}: ${detail}`);
      return { ok: false, status: 502, code: "error.voice.upstream_failed", detail: detail.slice(0, 200) };
    }
    return { ok: true, audio: Buffer.from(await res.arrayBuffer()) };
  } catch (err) {
    const detail = (err as Error)?.name === "TimeoutError" ? "elevenlabs took longer than 45s" : String((err as Error)?.message ?? err);
    console.warn(`[voice] tts ${voiceIdIn} failed: ${detail}`);
    return { ok: false, status: 502, code: "error.voice.upstream_failed", detail: detail.slice(0, 200) };
  }
}
