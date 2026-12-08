# Architectural Decisions

## ADR-001: Wrap `yt-dlp` + `curl_cffi` + `ffmpeg` instead of rewriting site extractors
- **Context:** Hand-rolled Node extractors (`youtubei.js`, etc.) only cover ~15–20 major platforms, struggle on long-tail sites (e.g., Dailymotion streams requiring TLS/browser impersonation), and require constant manual maintenance.
- **Decision:** Pair ClipDeck's clean UI/UX and option set with `yt-dlp` (with `curl_cffi` impersonation) and post-processing via `ffmpeg` / `ffprobe` inside `apps/api`.
- **Consequence:** Instant support for 1,000+ social media and video platforms through a single, focused interface.

## ADR-002: Keep a dedicated TypeScript media worker (`apps/api`) separate from `apps/web`
- **Context:** Next.js serverless/edge API routes are ill-suited for multi-minute `yt-dlp`/`ffmpeg` child processes, SSE progress streams, and multi-hundred-MB `HTTP 206` video streaming.
- **Decision:** Run `apps/api` as a persistent Node.js + TypeScript service (Fastify or Hono) and keep `packages/shared` as the single source of truth for types and validation. `apps/web` can be React + Vite (recommended for local/desktop speed) or Next.js without changing the backend contract.

## ADR-003: Always auto-remux fragmented MP4s after download
- **Context:** HLS/DASH streams downloaded as fMP4 (`iso5` / `iso6`) often lack standard MP4 sample tables (`nb_frames=N/A`), disabling timeline scrubbing and skip controls in players.
- **Decision:** Every finished download is inspected by `ffprobe` and losslessly remuxed (`ffmpeg -c copy -movflags +faststart`) when fragmented.

## ADR-004: Decouple file storage, metadata catalog, and vector indexing
- **Context:** A local folder works great on day 1, but users eventually want to connect their own database (Postgres, Supabase, SQLite), object storage (S3/R2), or a Vector DB for semantic/RAG search over saved videos, captions, and notes—without being forced to run a vector DB just to download a video.
- **Decision:** Define `StorageProvider`, `CatalogRepository`, and `VectorIndexProvider` interfaces in `packages/shared`. Default to `local` + `sqlite` + `none` (zero setup), while allowing any DB/vector provider to be plugged in via `.env` or Settings.
