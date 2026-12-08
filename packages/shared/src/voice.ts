/** extension: Automated ElevenLabs voice detective (extract → isolate → transcribe → match → say same words). */

export interface VoiceClipRequest {
  /** Start timestamp in seconds (defaults to 0). */
  startSec?: number;
  /** Clip duration in seconds (clamped 5–30, defaults to 15). */
  durationSec?: number;
  /** Apply local ffmpeg vocal bandpass + denoise + loudness normalization. */
  cleanLocal?: boolean;
}

export interface VoiceMatchRequest extends VoiceClipRequest {
  /** Run ElevenLabs /v1/audio-isolation first to strip background music & SFX. */
  isolateAudio?: boolean;
  /** Run ElevenLabs /v1/speech-to-text on the exact clip timeframe so candidate voices can speak the same words. */
  transcribe?: boolean;
  /** Max similar voices to return (1–25, default 8). */
  topK?: number;
  /** Similarity threshold 0..2 (lower = stricter match; omit for auto multi-pass). */
  similarityThreshold?: number;
  gender?: string;
  age?: string;
  category?: "professional" | "famous" | "high_quality";
}

export interface VoiceAuditionRequest {
  voiceId: string;
  /** Exact transcribed words from the video clip (capped at 300 chars). */
  text: string;
  modelId?: string;
  /**
   * The candidate's labels. If ElevenLabs refuses the voice (free plans can't speak Voice Library voices
   * via the API), the server speaks the words with the closest *premade* voice instead (see `VoiceStandIn`).
   */
  hints?: Pick<VoiceMatchItem, "gender" | "accent" | "age" | "useCase" | "description">;
  /** default true */
  allowStandIn?: boolean;
}

/** Sent back (header `X-Voice-Stand-In`, URI-encoded JSON) when a premade voice spoke in place of the candidate. */
export interface VoiceStandIn {
  voiceId: string;
  name: string;
  /** why the candidate itself couldn't speak */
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
  /** Ephemeral URL to play back the exact extracted audio clip for A/B comparison. */
  sampleUrl: string;
  /** Transcribed speech from that exact timeframe (empty if transcription disabled or failed). */
  transcript: string;
  languageCode: string | null;
  /** Ordered log of every automated flow step that ran. */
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
