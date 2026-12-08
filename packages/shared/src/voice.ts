/** extension: Automated ElevenLabs voice detective (extract → isolate → transcribe → match → say same words). */

export interface VoiceClipRequest {
  startSec?: number;
  durationSec?: number;
  cleanLocal?: boolean;
}

export interface VoiceMatchRequest extends VoiceClipRequest {
  isolateAudio?: boolean;
  transcribe?: boolean;
  topK?: number;
  similarityThreshold?: number;
  gender?: string;
  age?: string;
  category?: "professional" | "famous" | "high_quality";
}

export interface VoiceAuditionRequest {
  voiceId: string;
  text: string;
  modelId?: string;
  hints?: Pick<VoiceMatchItem, "gender" | "accent" | "age" | "useCase" | "description">;
  allowStandIn?: boolean;
}

/** Sent back (header `X-Voice-Stand-In`, URI-encoded JSON) when a premade voice spoke in place of the candidate. */
export interface VoiceStandIn {
  voiceId: string;
  name: string;
  reason: "error.voice.paid_plan_required" | "error.voice.voice_not_in_account";
}

export interface VoiceMatchItem {
  voiceId: string;
  name: string;
  category: string | null;
  previewUrl: string | null;
  accent: string | null;
  gender: string | null;
  age: string | null;
  useCase: string | null;
  description: string | null;
  languages: string[];
  matchTier?: "strict" | "close";
}

export interface VoiceMatchResponse {
  voices: VoiceMatchItem[];
  totalCount: number;
  isolated: boolean;
  startSec: number;
  clipDurationSec: number;
  sampleUrl: string;
  transcript: string;
  languageCode: string | null;
  stepsRun: string[];
}

export interface VoiceCapabilities {
  serverKeyConfigured: boolean;
  byokSupported: boolean;
}

export const VOICE_ERRORS = {
  "error.voice.missing_key": "enter an elevenlabs api key (or set ELEVENLABS_API_KEY in .env) to run automated voice matching.",
  "error.voice.invalid_key": "elevenlabs rejected the api key. double-check your xi-api-key.",
  "error.voice.no_audio": "this file has no audio track to analyze.",
  "error.voice.rate_limited": "elevenlabs rate limit or quota reached. wait a bit or check your credits.",
  "error.voice.paid_plan_required":
    "matched ✓, but elevenlabs' free plan can't speak library voices through the api. play the library preview below, or upgrade to starter to hear them say your words.",
  "error.voice.voice_not_in_account": "elevenlabs says this voice isn't available to your account. play the library preview below instead.",
  "error.voice.upstream_failed": "elevenlabs couldn't process this audio sample. try a cleaner 10–25s speech segment.",
  "error.voice.clip_failed": "ffmpeg couldn't extract an audio clip from this file.",
  "error.voice.invalid_audition": "provide both a voiceId and text to audition.",
} as const;
export type VoiceErrorCode = keyof typeof VOICE_ERRORS;
