# Architecture

## Vision

Give users one clean, ad-free hub where they can:
1. **Download media from anywhere** (YouTube, TikTok, Instagram, X/Twitter, Dailymotion, Facebook, Reddit, Vimeo, SoundCloud, etc.) with all the clean controls of `cobalt.tools`.
2. **Automatically repair/remux containers** so every downloaded video scrubs and skips cleanly.
3. **Watch immediately** in a fast, keyboard-first custom video player (variable speed pill, configurable skip steps, zoom/pan, audio controls, PiP).
4. **Store and organize anywhere** — default zero-config local folder + SQLite catalog, or plug in a user-provided database, cloud bucket (S3/R2), and optional Vector DB for future semantic/RAG search.

---

## Monorepo Structure

```text
apps/
├── web/                  # TypeScript Frontend (React/Vite or Next.js + Tailwind)
│   ├── src/
│   │   ├── features/
│   │   │   ├── downloader/   # Cobalt-style URL box, Auto/Audio/Mute, picker, live queue
│   │   │   ├── player/       # Custom player, VSC corner pill, zoom/pan, bottom bar
│   │   │   ├── remux/        # Drag-and-drop lossless container fixer
│   │   │   ├── library/      # Saved media grid/list, search, filters, metadata
│   │   │   └── settings/     # Cobalt-style tabbed settings + DB/Vector connection UI
│   │   └── lib/              # Typed API client + SSE subscriber
└── api/                  # Node.js + TypeScript Media Worker & HTTP Server
    ├── src/
    │   ├── routes/           # /health, /probe, /download, /remux, /jobs/:id/events, /videos, /stream/:id, /settings
    │   ├── queue/            # Bounded concurrent yt-dlp / ffmpeg job manager + SSE emitter
    │   ├── media/            # yt-dlp runner, ffprobe inspector, lossless +faststart remuxer, thumbnails
    │   └── storage/          # Implementations of StorageProvider, CatalogRepository, VectorIndexProvider
packages/
└── shared/               # Shared TS types, Zod schemas, defaults, and adapter interfaces
```

---

## Request & Streaming Flows

### 1. Download Flow
```text
Web UI (POST /api/download { url, settings })
  └─> API validates with shared Zod schema & enqueues DownloadJob
  └─> Returns { jobId } immediately (202 Accepted)
  └─> Web UI subscribes to GET /api/jobs/:jobId/events (SSE)
  └─> Worker spawns yt-dlp (with curl_cffi impersonation & Cobalt-mapped quality/codec/audio flags)
  └─> On completion: runs ffprobe
        ├─ If fragmented (iso5/iso6/dash or nb_frames=N/A) -> ffmpeg -c copy -movflags +faststart
        └─ Otherwise keeps file untouched
  └─> Saves file via StorageProvider, writes metadata via CatalogRepository, optionally indexes via VectorIndexProvider
  └─> Emits SSE { status: "done", mediaItem } -> UI offers instant "Play Now"
```

### 2. Playback & Seeking Flow
```text
Player (<video src="/api/stream/:id">)
  └─> Browser sends Range: bytes=start-end
  └─> API responds 206 Partial Content with Accept-Ranges: bytes
  └─> Enables instant scrubbing, ±5/10/15/30s jumps, and 0.5x–2.0x playback without loading the whole file into memory
```

### 3. Lossless Remux Flow (`Remux` tool)
```text
User drops broken local video/audio -> POST /api/remux (multipart upload or local path)
  └─> ffmpeg -y -i input -c copy -movflags +faststart output
  └─> Zero re-encoding, preserves original quality, repairs duration/timestamps/seek tables
```
