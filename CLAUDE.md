# CLAUDE.md — Video Player & Downloader

Claude Code loads this file automatically. It follows the exact rules in [`AGENTS.md`](AGENTS.md).

## Quick Summary
1. Read [`docs/README.md`](docs/README.md) before scaffolding or editing features.
2. Put shared TypeScript types, Zod schemas, and DB/Vector adapter interfaces in `packages/shared`.
3. Keep `yt-dlp` + `curl_cffi` + `ffmpeg` + `ffprobe` execution, SSE job progress, and HTTP `Range` streaming inside `apps/api`.
4. Keep the UI (`apps/web`) matching `cobalt.tools` clarity + the custom keyboard-first player spec in [`docs/player-spec.md`](docs/player-spec.md).
5. Support **bring-your-own DB / storage / vector DB** via the adapter pattern in [`docs/storage-and-vectordb.md`](docs/storage-and-vectordb.md) (defaulting to local disk + SQLite so it works zero-config out of the box, while letting users plug in Postgres/pgvector, Supabase, Qdrant, S3/R2, etc.).
6. Do not commit `.env*`, cookies, or downloaded media files.

@AGENTS.md
