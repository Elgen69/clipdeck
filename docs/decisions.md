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

## ADR-005: Principal-engineer standards — checks over prose, no comments in source
- **Context:** Agents generate most new code by copying what already sits in source. Comments rot, nothing enforces them, and agents use them to justify shortcuts. Long markdown rules steer agents less reliably than a failing check.
- **Decision:** Adopt the rules in [`principal-engineer-rules.md`](principal-engineer-rules.md). Source carries no comments beyond tool directives and one-line contracts on exported `packages/shared` symbols; per-file invariants move to [`module-notes.md`](module-notes.md). `scripts/standards/check.mjs` enforces comments, `any`, and app/shared boundaries as errors inside `pnpm verify` and the pre-commit hook. Cross-feature imports and stray inline SVG icons are warnings until the existing ones are moved.
- **Consequence:** Rules live where they fail fast. New repeated mistakes become new checks, not new paragraphs.

## ADR-006: Discovery runs on the server, never on the visitor's accounts
- **Context:** The owner works as a clipper / content manager. Researching or warming up a niche from their own browser trains their real YouTube, TikTok and Instagram feeds. They want search and a reels-style feed curated from their own library instead, with no account involved.
- **Decision:** Search (`GET /api/search`) and feed playback (`GET /api/preview`) are server-side: yt-dlp without cookies, the Dailymotion public API, and DuckDuckGo `site:` results for TikTok and Instagram, which have no keyword search in yt-dlp. The browser only talks to our API, and links that open the real site are labelled as such. "For you" shelves are deterministic functions of the library (`features/discover/seeds.ts`), with no AI. Instagram may use a separate **test** account's cookies (`INSTAGRAM_TEST_COOKIES`), only when anonymous access is refused, and never in public mode.
- **Consequence:** Previews cost server bandwidth (capped at 6 concurrent streams, rate-limited in public mode). TikTok and Instagram coverage depends on the web index. Paywalled clips (TikTok "Drama") and login-walled posts show "no preview" and can be skipped.
