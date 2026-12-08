export interface DonateLink {
  label: string;
  url: string;
  note: string;
  isPlaceholder?: boolean;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  notes: string[];
}

export const DONATE_LINKS: DonateLink[] = [
  {
    label: "ko-fi",
    url: "#TODO-add-kofi-url",
    note: "TODO: replace with your ko-fi link for one-time tips",
    isPlaceholder: true,
  },
  {
    label: "github sponsors",
    url: "#TODO-add-github-sponsors-url",
    note: "TODO: replace with your github sponsors profile",
    isPlaceholder: true,
  },
  {
    label: "buy me a coffee",
    url: "#TODO-add-bmac-url",
    note: "TODO: replace with your buy me a coffee link",
    isPlaceholder: true,
  },
];

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "0.1.0",
    date: "2026-12-08",
    title: "first release",
    notes: [
      "cobalt-compatible local api powered by yt-dlp, curl_cffi, and ffmpeg",
      "live server-sent events processing queue with cancel, retry, and multi-item picker support",
      "searchable local media library backed by sqlite with range streaming and saved resume positions",
      "full react port of the custom player: draggable speed badge (0.5x–2.0x), configurable skip steps, audio cluster, zoom & drag-to-pan, and pip",
      "lossless drag-and-drop remux tool (+faststart) with before/after container probe comparison",
    ],
  },
];
