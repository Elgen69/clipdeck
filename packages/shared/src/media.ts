export type SkipStepSeconds = 5 | 10 | 15 | 30;

export interface PlayerPreferences {
  playbackRate: number;
  skipSeconds: SkipStepSeconds;
  volume: number;
  muted: boolean;
  pillPosition: { x: number; y: number } | null;
  pillVisible: boolean;
}

export const DEFAULT_PLAYER_PREFERENCES: PlayerPreferences = {
  playbackRate: 1.0,
  skipSeconds: 5,
  volume: 1.0,
  muted: false,
  pillPosition: null,
  pillVisible: true,
};

export interface FormatOption {
  formatId: string;
  ext: string;
  resolution: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  vcodec: string | null;
  acodec: string | null;
  tbrKbps: number | null;
  filesizeBytes: number | null;
}

export interface MediaProbeResult {
  url: string;
  extractor: string;
  id: string;
  title: string;
  uploader: string | null;
  durationSec: number | null;
  thumbnailUrl: string | null;
  isPlaylist: boolean;
  entriesCount: number;
  formats: FormatOption[];
}

export interface MediaItem {
  id: string;
  sourceUrl: string | null;
  platform: string;
  extractorId: string | null;
  title: string;
  uploader: string | null;
  description: string | null;
  tags: string[];
  notes: string | null;
  filename: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  wasRemuxed: boolean;
  subtitleKeys: string[];
  resumeSec: number;
  vectorIndexedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
