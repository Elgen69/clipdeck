# ClipDeck

Universal media downloader powered by `yt-dlp` + `ffmpeg` + `curl_cffi` so it works across **any** social media or video site, paired with a custom keyboard-first **Video Player**, GPU/AI **Upscaler**, **ElevenLabs Voice Detective**, and a **pluggable Storage + Vector/RAG-ready Database layer**.

---

## Layout

```text
Video Player And Downloader/
├── apps/
│   ├── web/                 <- Frontend app (TypeScript: React/Next.js + Tailwind)
│   └── api/                 <- Backend media worker (Node.js + TypeScript: yt-dlp, ffmpeg, SSE, HTTP Range)
├── packages/
│   └── shared/              <- Shared TypeScript contracts (download settings, jobs, player prefs, DB & Vector adapters)
├── docs/                    <- Read first: architecture, downloader features, player spec, DB & Vector/RAG design
│   ├── README.md
│   ├── architecture.md
│   ├── decisions.md
│   ├── downloader-features.md
│   ├── player-spec.md
│   └── storage-and-vectordb.md
├── AGENTS.md                <- Rules for anyone (human or AI) working in this repo
├── CLAUDE.md                <- Same rules for Claude Code
├── .env.example             <- Configurable storage paths, DB URLs, and vector DB providers
├── package.json             <- pnpm workspace root
├── pnpm-workspace.yaml
├── Launch Player & Downloader.bat   <- v0 prototype launcher (still works)
├── server.py                        <- v0 Python prototype server
└── player.html                      <- v0 single-file HTML prototype player
```

> **Note on the v0 prototype:** `player.html`, `server.py`, and `Launch Player & Downloader.bat` remain at the repo root as a working reference implementation until `apps/web` and `apps/api` reach parity.

---

## Run it

```bash
pnpm install        # once
pnpm dev            # api → http://127.0.0.1:9000   web → http://127.0.0.1:5173
```

| Command | What it does (all deterministic, no AI needed) |
|---|---|
| `pnpm tools:check` | checks node, pnpm, yt-dlp, curl_cffi, ffmpeg, ffprobe, free ports, with fix hints |
| `pnpm tools:upscaler` | install the Real-ESRGAN AI upscaler into `tools/` (optional; the fast upscaler needs only ffmpeg) |
| `pnpm models:web` | build the in-browser AI upscaler models into `apps/web/public/models` (needs `pip install numpy onnx`) |
| `pnpm e2e:upscale` | end-to-end test of the in-browser upscaler on this machine's GPU |
| `pnpm icons` | re-render the PNG icons from `apps/web/public/favicon.svg` |
| `pnpm tools:update` | upgrades yt-dlp + curl_cffi (first thing to try when a site stops working) |
| `pnpm typecheck` | strict TypeScript across all packages |
| `pnpm smoke` | boots the API on a spare port with throwaway folders and checks every endpoint offline |
| `pnpm smoke:online [url]` | same, plus a real download through `POST /` → `GET /tunnel` |
| `pnpm verify` | typecheck + smoke + production web build. **Run before calling any change done.** |

The API exposes a clean JSON media contract (`POST /`, `GET /`, `GET /tunnel`, `POST /session`) plus `/api/*` endpoints for the queue, library, upscaler, and voice matching. See [`docs/api.md`](docs/api.md).

---

## Core Pillars

1. **Download From Anywhere (Clean UX + Universal Extraction):**
   - Focused URL input with `Auto` / `Audio` / `Mute` modes, multi-item picker (carousels/playlists), video quality & codec ceilings (`8K+` down to `240p`; `H.264`, `AV1`, `VP9`), audio format/bitrate conversion (`Best`, `MP3`, `OGG`, `WAV`, `Opus`; `320`–`8 kb/s`), and filename styles.
   - Backed by `yt-dlp` + `curl_cffi` impersonation + `ffmpeg` so YouTube, TikTok, Instagram, X/Twitter, Dailymotion, SoundCloud, Vimeo, Reddit, and 1,000+ sites work reliably.
2. **Lossless Remuxer (`Remux` tool):**
   - Drag-and-drop container fixer (`ffmpeg -c copy -movflags +faststart`) + automatic post-download check (`ffprobe`) for fragmented MP4s (`iso5`/`iso6` or missing `nb_frames`) so scrubbing and skipping always work.
3. **Custom Power Player:**
   - Tiny draggable Video Speed Controller corner pill (`A`/`D` ±0.1x from `0.5x`–`2.0x`, `S`/`R` reset, `V` hide).
   - Configurable skip steps (`5s` / `10s` / `15s` / `30s`) on `←` / `→` and bottom bar buttons.
   - Audio controls (`↑`/`↓` volume, `M` mute, slider), zoom & drag-to-pan (`0` recenter), Picture-in-Picture, and saved resume position.
4. **Bring-Your-Own Storage & Vector/RAG-Ready DB:**
   - Not tied to just a local folder: pluggable **Media Catalog DB** (SQLite / Postgres / Supabase / custom URL) + **Blob Storage** (local disk / S3 / R2) + optional **Vector Index** (pgvector / Qdrant / Chroma / LanceDB) for future semantic/RAG search over video titles, transcripts, tags, and notes.

---

## Read First

- [`docs/README.md`](docs/README.md) — index of all architecture, product, and database docs
- [`docs/architecture.md`](docs/architecture.md) — monorepo structure, data flows, and API boundaries
- [`docs/downloader-features.md`](docs/downloader-features.md) — downloader feature and settings specification
- [`docs/player-spec.md`](docs/player-spec.md) — custom player controls, shortcuts, and UX behavior
- [`docs/storage-and-vectordb.md`](docs/storage-and-vectordb.md) — pluggable DB, object storage, and vector/RAG adapter design
- [`AGENTS.md`](AGENTS.md) / [`CLAUDE.md`](CLAUDE.md) — engineering and repo rules

## Open source

MIT licensed (see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)). Contributions: [`CONTRIBUTING.md`](CONTRIBUTING.md).
Run it for yourself with `pnpm dev`, or host a public instance with Docker. See [`docs/deploy.md`](docs/deploy.md).

## Upscaling

- **On this device** (`#/upscale`): Real-ESRGAN in the browser on your own GPU (WebGPU). Works on public instances; nothing is uploaded.
  Build the models once with `pnpm models:web`; `pnpm e2e:upscale` proves it end to end (headless Edge/Chrome + GPU).
- **Server** (library → "upscale"): native Real-ESRGAN / GPU scaling for self-hosted installs (`pnpm tools:upscaler`). Off in public mode.
