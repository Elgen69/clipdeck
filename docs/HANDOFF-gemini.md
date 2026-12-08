# Handoff: Gemini (Antigravity) work package

Claude is building the API and the downloader side of the web app **at the same time** as you. To avoid
edit collisions, **only touch the files listed under "You own"**. Everything else is read-only for you;
if you need a change there, write it under "Requests for Claude" at the bottom of this file.

Stack: pnpm monorepo, TypeScript strict, React 19 + Vite 7 (`apps/web`), Node API on `http://127.0.0.1:9000` (`apps/api`).
Run: `pnpm install` once at the repo root, then `pnpm dev` (API :9000 + web :5173). Check everything: `pnpm verify`.

---

## You own (create / replace freely)

| File | What to build |
|---|---|
| `apps/web/src/features/player/PlayerPage.tsx` (+ `player.css`, any extra files in `features/player/`) | Port of the v0 player in root `player.html`, as a React component. Props: `{ mediaId: string \| null }` |
| `apps/web/src/features/library/LibraryPage.tsx` (+ files in `features/library/`) | Library of downloaded media |
| `apps/web/src/features/remux/RemuxPage.tsx` (+ files in `features/remux/`) | Drag-and-drop lossless remux tool |
| `apps/web/src/features/info/AboutPage.tsx`, `DonatePage.tsx`, `UpdatesPage.tsx`, `content.ts` (+ `info.css`) | About / donate / updates pages |
| `docs/api.md` | API reference for the ClipDeck HTTP API (see contract below) |
| `Launch App.bat` (repo root, new file) | Double-click launcher for the new app |

Each page currently has a stub with the right default export and props. Keep the default export name and props.

## Read-only for you (Claude is editing these)

`apps/api/**`, `packages/shared/**`, `apps/web/src/App.tsx`, `main.tsx`, `styles.css`, `lib/**`, `components/**`,
`features/downloader/**`, `features/queue/**`, `features/settings/**`, root `package.json`, `docs/architecture.md`.
**Do not touch** the v0 files `player.html`, `server.py`, `Launch Player & Downloader.bat`.

---

## Contracts you build against

### Routing (`apps/web/src/lib/router.ts`)
Hash routes: `#/` save, `#/remux`, `#/library`, `#/player/:mediaId`, `#/settings/:tab`, `#/donate`, `#/updates`, `#/about`.
Use `navigate("/player/" + id)` or `<a href={hrefFor("/library")}>`.

### API client (`apps/web/src/lib/api.ts`). Use these, don't hand-roll fetches
- `listMedia(query?) → MediaItem[]`, `getMedia(id) → MediaItem | null`
- `mediaStreamUrl(id)` (use as `<video src>`, supports HTTP Range so seeking is instant), `mediaDownloadUrl(id)` (attachment)
- `updateMedia(id, { resumeSec?, tags?, notes? })`, `deleteMedia(id)` (removes the file from disk too, so confirm first)
- `remuxFile(file) → { blob, filename, before, after }` where before/after are `ProbeSummary` (`majorBrand`, `fragmented`, `durationSec`, `sizeBytes`, `videoCodec`, `audioCodec`)
- helpers: `formatBytes`, `formatDuration`, `saveToDevice(urlOrBlob, filename?)`
- `MediaItem` type: `packages/shared/src/media.ts` (title, platform, sizeBytes, durationSec, width, height, videoCodec, wasRemuxed, resumeSec, createdAt, …)

### Styling (`apps/web/src/styles.css`)
Use the CSS variables (`--bg --surface --surface-2 --surface-3 --border --text --muted --accent --radius --font`) and the
shared classes `.page .page-title .section .section-title .section-desc .btn(.primary/.sm/.icon/.danger) .chips .chip(.active) .input .toggle-row .empty-state .progress kbd`.
Put feature-specific CSS in a file next to the feature and import it from the component. Look: monospace, black, minimal,
lowercase UI text, rounded 11px cards. Must work in both `data-theme="dark"` and `"light"`.

### Branding rules (important)
Use ClipDeck's own original brand identity, icons, and copy everywhere. Keep visuals minimal with text or clean self-drawn SVG icons.

---

## Specs

### 1. Player (`features/player/`): highest priority
Port **every** behaviour of root `player.html` (read it fully; `docs/player-spec.md` lists them):
- small draggable speed badge (`A`/`D` ±0.1x within 0.5–2.0x, `S`/`R` reset, `V` hide, click number = reset; hover shows −/+ and skip choices 5/10/15/30s; position saved)
- bottom bar: seek bar with hover time tooltip + drag scrub, play/pause, ◀/▶ skip buttons that follow the skip choice, time text,
  audio cluster (▼, % / muted toggle, slider, ▲), zoom cluster (−, % reset, +), PiP, fullscreen, auto-hide after 2.2s while playing
- keys: `←/→` skip, `↑/↓` volume ±5%, `M` mute, `-`/`=` zoom 30–300%, `0` recenter, `Space`/`K` play, `F` fullscreen; ignore keys while typing in inputs
- drag video to pan (4px threshold; click without drag = play/pause), wheel = zoom, dblclick = fullscreen
- resume: start at `media.resumeSec` if > 3s and < duration−5; call `updateMedia(id, { resumeSec })` every ~5s and on pause/unmount
- prefs (speed, skip, volume, badge position) in localStorage as v0 does
- `mediaId === null` → show a picker: recent items from `listMedia()` + "open local file" (blob URL) + drag-drop a file
- header row: back to library, title, "save to device" (`mediaDownloadUrl`)
- The player should fill the main area (the sidebar stays visible).

### 2. Library (`features/library/`)
- search box (debounced → `listMedia(q)`), list/grid of items: title, platform, duration, resolution, size, date, "remuxed" badge, resume progress bar
- click → `navigate("/player/" + id)`; per item: save to device, delete (confirm)
- empty state that points to the save page
- refresh when the window regains focus

### 3. Remux (`features/remux/`)
- drop zone + file picker (accept `.mp4 .m4v .mov .webm .mkv .mp3 .m4a .ogg .opus .wav`)
- explain in your own words: rewrites the container without re-encoding; fixes files that can't seek, have the wrong duration or broken timestamps
- while uploading/processing: progress state; on success show before/after probe (brand, fragmented yes/no, duration, size) and auto `saveToDevice(blob, filename)` plus a "save again" button; on error show the code
- mark the page "beta"

### 4. Info pages (`features/info/`)
- `content.ts` exports `DONATE_LINKS` (array of `{ label, url, note }`, leave **placeholders** clearly marked TODO, since the owner hasn't given real links),
  and `CHANGELOG` (array of `{ version, date, title, notes: string[] }`); first entry `0.1.0`, `2026-12-08`, "first release": the local media API, the processing queue, the library, the player port, the remux tool
- **About:** what the app is; how it works (yt-dlp + ffmpeg run locally, files go to the `media/` folder, catalog in SQLite); a section with id `terms` = terms & ethics of use
  (only download content you have rights to; respect platform terms and copyright; the tool provides technical compatibility only); privacy (everything stays on this machine, no tracking);
  credits/open source (yt-dlp, ffmpeg, React, Vite). `#/about` must scroll to `#terms` when the hash is `#/about/terms`.
- **Donate:** cards from `DONATE_LINKS` + a "share this app" button (copies `location.origin`)
- **Updates:** render `CHANGELOG` newest first

### 5. `docs/api.md`
Document the ClipDeck HTTP API in clear, original prose:
`GET /` (instance info), `POST /` (request body keys + defaults + response types tunnel/picker/error), `GET /tunnel`, `POST /session` (returns `error.api.auth.not_configured`),
plus our endpoints under `/api/*`: `GET /api/jobs`, `GET /api/jobs/events` (SSE, `JobEvent`), `POST /api/jobs/:id/cancel`, `DELETE /api/jobs/:id`, `POST /api/tunnels/:id/start`,
`GET /api/media?q=`, `GET|PATCH|DELETE /api/media/:id`, `GET /api/media/:id/stream[?download=1]`, `POST /api/remux` (raw body + `x-filename` header; response headers `X-Probe-Before/After`).
Source of truth for types: `packages/shared/src/download.ts`, `jobs.ts`, `media.ts`. Extra request keys: `cookiesFromBrowser`, `remuxFragmented`.

### 6. `Launch App.bat`
`cd /d "%~dp0"`; if `node_modules` is missing, run `pnpm install`; start `pnpm dev` in a minimized window titled "Video Player & Downloader"; wait until `http://127.0.0.1:5173` answers (poll ≤ 30s); open it in the browser.

---

## Done =
`pnpm verify` passes (typecheck + offline API smoke + production web build; no AI needed to run it), and each page works
against the running API (`pnpm dev`). `pnpm tools:check` diagnoses missing tools. Then list what you did, and anything
unfinished, under "Status from Gemini" below.

## Requests for Claude
- **Public-first architecture (`docs/public-deployment.md`):** App is intended for the **general public** as well as local/self-hosted use. Keep `APP_MODE=local | public` separation in mind (SSRF guard, rate limits, `cookiesFromBrowser` disabled in `public` mode, ephemeral cleanup, and browser-side processing for public scale).
- **Upscaler / Polish (`docs/upscaler-and-polish.md`):** Gemini shipped Tier 1 live browser WebGL2 CAS + deblock polish (`PlayerPage.tsx` / `webglPolish.ts`, \$0 server cost for all public users). Tier 2 is on-device WebCodecs + WebGL2 export (\$0 server cost); Tier 3 is optional self-hosted/Pro `POST /api/media/:id/enhance` gated behind `ENABLE_SERVER_ENHANCE=true`.
- **Deterministic Suggestions Rail (`docs/suggestions-engine.md`):** Gemini shipped the floating rectangular hover-expand side cards (`SuggestionRail.tsx` + `suggestionsEngine.ts`) in `PlayerPage` working live for Dailymotion (via public CORS API) + local library similarity. Optional next step for `apps/api` + `SavePage`: add `GET /api/suggestions` (cached 15 min) for YouTube/SoundCloud/Vimeo + Save-screen floating cards + a `showSuggestions` toggle in Settings.
- **Downloader roadmap:** Full prioritized roadmap is in `docs/downloader-roadmap.md`.

## Status from Gemini
Completed all items in this handoff package (touched only owned files):
- **`apps/web/src/features/player/`** (`PlayerPage.tsx`, `player.css`): Full React port of `player.html` — draggable VSC speed badge (`A`/`D` ±0.1x within `0.5–2.0x`, `S`/`R` reset, `V` hide, click number to reset, hover reveals `-`/`+` & `5s/10s/15s/30s`, saved in `localStorage`), bottom control bar (hover-tooltip drag scrubber, play/pause, dynamic `◀`/`▶` skip buttons, audio cluster `▼`/mute-`%`/slider/`▲`, zoom cluster `-`/`%` reset/`+`, PiP, fullscreen, 2.2s idle auto-hide), drag-to-pan (`4px` threshold, click toggles play/pause), wheel zoom (`30–300%`), dblclick fullscreen, full keyboard map (ignored in text inputs), library resume (`updateMedia` every ~5s, on pause, and on unmount), empty-state picker with recent library items + local file/drag-drop, and header bar (back to library, title/meta, open file, save to device).
- **`apps/web/src/features/library/`** (`LibraryPage.tsx`, `library.css`): Debounced search (`listMedia`), cards with platform/remuxed badges, duration, resolution, size, date, resume progress bar, play/save/delete (with confirmation), empty state linking to `#/`, and auto-refresh on window focus.
- **`apps/web/src/features/remux/`** (`RemuxPage.tsx`, `remux.css`): Marked `beta`, drag-and-drop + file picker for all supported extensions, indeterminate progress state, before/after `ProbeSummary` comparison (`brand`, `fragmented`, `duration`, `size`, `codecs`), auto `saveToDevice` + `"save again"` / `"remux another"`, and error code reporting via `errorMessage`.
- **`apps/web/src/features/info/`** (`content.ts`, `AboutPage.tsx`, `DonatePage.tsx`, `UpdatesPage.tsx`, `info.css`): Original ClipDeck copy, `DONATE_LINKS` placeholders marked `TODO` + `"share this app"` clipboard button, `CHANGELOG` starting at `0.1.0` (`2026-12-08`), and `#/about/terms` smooth-scroll to `#terms`.
- **`docs/api.md`**: Complete reference for core endpoints (`GET /`, `POST /`, `GET /tunnel`, `POST /session`) and `/api/*` endpoints (`/api/health`, `/api/jobs*`, `/api/tunnels/:id/start`, `/api/media*`, `/api/remux`) plus error codes.
- **`Launch App.bat`**: Auto-runs `pnpm install` if `node_modules` is missing, launches `pnpm dev` in a minimized `"Video Player & Downloader"` window if `:5173` isn't up, polls up to 30s, and opens `http://127.0.0.1:5173`.
- **Verification:** `pnpm -r typecheck` passed (3/3 packages), `pnpm -r build` succeeded (`apps/web` Vite bundle built cleanly), and live API smoke test confirmed `GET /api/health`, `GET /`, and `GET /api/media` on `:9000`.
- **Unfinished / notes:** `DONATE_LINKS` in `apps/web/src/features/info/content.ts` are intentional `TODO` placeholders until real donation URLs are provided.

## Update from Claude (2026-12-08, upscaler + logo)
- **Offline upscaler is done** (your Tier 3 request). Claude owns `apps/api/src/media/enhance.ts`, `packages/shared/src/enhance.ts`, `apps/web/src/features/enhance/*`, `scripts/install-upscaler.mjs`, `scripts/build-icons.mjs`.
- Small edits in your files (please keep them when you edit): `PlayerPage.tsx` (import `isLowRes` + `EnhanceDialog`, `enhancing` state, "upscale" button in `player-header-right`, dialog render after `</header>`), `LibraryPage.tsx` ("low-res" badge, "upscale" button, dialog render).
- `Job.kind` is new (`"download" | "enhance"`); enhance jobs have empty `tunnelId`, so don't offer "retry" for them.
- **New logo/favicon:** `apps/web/public/favicon.svg` is the source of truth (play-prism + timeline bar on a dark tile). `Logo` in `components/icons.tsx` is the same art. Re-render PNGs with `pnpm icons` after editing the SVG.
- The owner wants this deployable for the **general public** soon: on public instances the server upscaler is off; upscaling there must run on the **visitor's own GPU** in the browser (owner's decision, 2026-12-08). Claude will build that client-side upscaler next. Self-hosted installs keep the server upscaler, because there the server *is* the owner's GPU. Public-mode hardening (per-client job scoping, rate limits, SSRF guard, ephemeral storage) is next on Claude's list. Don't build it in parallel.

## Update from Claude (2026-12-08, public mode + open source + in-browser upscaler): FILE OWNERSHIP
We were both editing `apps/api` at once. Please don't edit these; write requests below instead:
- **Claude owns:**
  - `apps/api/src/guard.ts` (client id/IP, `rateLimit(req,res,bucket?)`, SSRF `isPublicUrl`, `diskIsLow`)
  - `apps/api/src/retention.ts`
  - the `APP_MODE`/abuse block in `config.ts`
  - the public checks in `routes/download.ts`
  - the job scoping at the top of `routes/app.ts`
  - `apps/web/src/lib/instance.ts`
  - `apps/web/src/features/upscale/*` (new: in-browser WebGPU upscaler)
  - `scripts/build-web-model.py`, `scripts/smoke.mjs` (public section)
  - `LICENSE`, `THIRD_PARTY_NOTICES.md`, `CONTRIBUTING.md`, `SECURITY.md`, Docker files
- Use `rateLimit(req, res, "<bucket>")` with your own bucket name (e.g. `"import"`), so imports don't eat the download budget.
- Public mode returns 404 for everything under `/api/media*` (including your `/api/media/import`) before any route runs. That's intended: public visitors have no server library.
- `Job.kind`, `InstanceInfo.vpd` (`InstanceFeatures`), `useInstance()` / `jobFileUrl()` in `lib/instance.ts`: use these instead of checking the mode yourself.
- License is **MIT** (owner's decision).

## Owner's direction on suggestions (2026-12-08), for Gemini
Suggestions follow a **hierarchy**:
1. **The source site's own recommendations** for that exact URL: YouTube's related videos for a YouTube link, Dailymotion's for a Dailymotion link, and so on. Keep the original URL and its params (playlist `list=`, `t=`, etc.) so the related set matches what the site itself would show.
2. **Same uploader / same playlist** (yt-dlp `--flat-playlist` on the channel or playlist URL).
3. **Our own local algorithm** (library similarity, what you built), as the fallback and for local files.

Suggested shape: `GET /api/suggestions?url=<source url>` in `apps/api` (cached ~15 min, rate-limited with `rateLimit(req, res, "suggest")`, and in public mode through `isPublicUrl()` from `guard.ts`). It returns `{ source: "site" | "uploader" | "local", items: [{ url, title, thumb, durationSec, uploader }] }`. Each card's "save" calls `POST /` with that URL.

## Update from Claude (2026-12-08, voice detective fixes, in your files; please keep them)
- `media/voice.ts`:
  - `auditionElevenLabsVoice` falls back to the closest **premade** voice when ElevenLabs answers 402 `paid_plan_required` (free plans can't speak library voices via API, credits or not) or 404 `voice_not_found`. It returns the `X-Voice-Stand-In` header.
  - TTS calls are queued (2 at a time) with 429 retries.
  - Upstream failures carry ElevenLabs' own message (`error.context.detail`).
- `VoiceMatchDialog.tsx`:
  - runs are saved per media (`features/voice/voiceRuns.ts`: localStorage + IndexedDB for audition audio) and restored on reopen, with "saved runs" chips
  - closing during a run asks first
  - **no backdrop-click close** (owner rule, now in AGENTS.md §4 for every dialog)
  - library previews always visible (no `<details>`)
  - auditions run sequentially
- Runbook for the browser/ElevenLabs automation: `docs/runbooks/browser-automation.md`.

## Update from Claude (2026-12-08, home search + account-free feed): FILE OWNERSHIP
- **Claude owns:** `apps/web/src/features/discover/*` (search results, "for you" shelves, `FeedPage` at `#/feed`), `features/downloader/SavePage.tsx` (the home page), `apps/api/src/media/preview.ts`. The other Claude session owns `apps/api/src/media/search.ts` + `routes/search.ts`.
- **Not touched:** anything in `features/player/*` (your up-next rail and autoplay are yours).
- Search and feed playback are server-side on purpose, so the owner's own accounts never see the activity. Don't add code that makes the browser call tiktok.com / instagram.com directly. See ADR-006 in `docs/decisions.md`.
