# Full Codebase Audit — Tickets & User Acceptance Criteria (UAC)

Audited every file across `apps/api/src/**`, `apps/web/src/**`, and `packages/shared/src/**` for security vulnerabilities, abuse/spam vectors, crashes, routing edge cases, memory leaks, and UX bugs — with special attention to **public multi-user readiness**.

Every ticket includes concrete **User Acceptance Criteria (UAC)** and a **deterministic verification check** to add to `scripts/smoke.mjs` (`pnpm verify`).

---

## Summary Board

| Priority | Count | Focus |
|---|---:|---|
| **P0 — Critical Security & DoS** | 6 | SSRF, unbounded uploads, auth bypass on `/api/*`, probe flood DoS, host cookie leak, Windows drive-escape |
| **P1 — High Reliability & Crashes** | 6 | Malformed URI 500/white-screen crashes, expired tunnel bypass, job/IP memory leaks, Windows orphan processes |
| **P2 — Medium UX, Sync & Routing Bugs** | 6 | Library not refreshing on job done, stale `LangInput` on reset, hidden queue from Player, picker burst spam, missing `extractorId`/`uploader` |
| **P3 — Public Readiness & Polish** | 2 | Host header poisoning, silent storage-provider fallback |

---

## P0 — Critical Security & DoS

### `VPD-001` — SSRF Vulnerability on `POST /` URL Validation
- **Where:** `packages/shared/src/download.ts` (`parseDownloadRequest`), `apps/api/src/routes/download.ts` (`requestMedia`)
- **Bug:** Only checks `url.protocol === "http:" || "https:"`. On a public server, attackers can pass `http://169.254.169.254/latest/meta-data/`, `http://127.0.0.1:9000/...`, `http://[::1]/...`, or RFC1918 LAN IPs (`10.x`, `172.16-31.x`, `192.168.x`) straight into `yt-dlp`.
- **Fix:** Add DNS resolution (`dns.lookup(..., { all: true })`) + private/loopback/link-local IP blocklist before calling `probe()` (configurable via `ALLOW_PRIVATE_URLS=false` default in public mode).
- **UAC:**
  - `POST /` with `http://127.0.0.1:9000/api/health`, `http://localhost/...`, `http://169.254.169.254/...`, or `http://[::1]/` returns `400` with `error.api.link.invalid` before `yt-dlp` is ever spawned.
  - Public internet URLs continue working unchanged.
  - **Smoke check:** Add SSRF test cases to `scripts/smoke.mjs`.

### `VPD-002` — Unbounded Disk-Fill DoS on `POST /api/remux`
- **Where:** `apps/api/src/routes/app.ts` (`remux`, line 182)
- **Bug:** `await pipeline(req, fs.createWriteStream(input))` streams indefinitely with **zero byte cap**. Any user can upload gigabytes and fill the server disk.
- **Fix:** Enforce a streaming byte-counter transform (default `REMUX_MAX_BYTES=512 MiB`, configurable via env). On overflow, abort stream, delete temp file immediately, and return `413 Payload Too Large` (`error.api.content.too_long`).
- **UAC:**
  - Uploading a body larger than `REMUX_MAX_BYTES` aborts immediately with `413` and leaves zero temp files in `data/tmp`.
  - Valid files under the limit remux normally.
  - **Smoke check:** Boot smoke API with small test cap or test `Content-Length` rejection in `scripts/smoke.mjs`.

### `VPD-003` — `API_KEY` Auth Bypass on All `/api/*` Endpoints + Timing Attack
- **Where:** `apps/api/src/routes/download.ts` (lines 36–40), `apps/api/src/routes/app.ts` (entire handler)
- **Bug:** When `API_KEY` is configured, it is ONLY checked on `POST /` using plain `!==` (vulnerable to timing side-channel). Every `/api/*` route (`DELETE /api/media/:id`, `POST /api/media/:id/enhance`, `POST /api/remux`, `GET /api/media`, `POST /api/jobs/:id/cancel`) has **zero auth check**, allowing any unauthenticated caller to delete files or trigger GPU jobs.
- **Fix:** Centralize constant-time (`crypto.timingSafeEqual`) auth middleware in `apps/api/src/index.ts` covering `POST /` and all `/api/*` routes (exempting `/api/health` and signed `/tunnel` + signed stream tokens), and add API key header support in `apps/web/src/lib/api.ts` + Settings.
- **UAC:**
  - When `API_KEY` is set, unauthenticated calls to `GET /api/media`, `DELETE /api/media/:id`, `POST /api/remux`, and `POST /api/media/:id/enhance` return `401 error.api.auth.key.missing`.
  - Wrong key returns `401 error.api.auth.key.invalid` using constant-time comparison.
  - When `API_KEY` is unset (local default), all routes remain open.

### `VPD-004` — Unbounded `POST /` Probe Flood & Duplicate Download Spam
- **Where:** `apps/api/src/routes/download.ts` (`requestMedia`, lines 57 & 88), `apps/api/src/queue/jobs.ts`
- **Bug:** Unlike downloads (`maxConcurrent: 2`) and upscaling (now rate-limited & capped at 3), `POST /` has **zero rate limit, zero probe concurrency cap, and zero duplicate-URL dedupe**. Flooding 200 requests spawns 200 concurrent `yt-dlp -J` processes and queues 200 duplicate downloads.
- **Fix:**
  1. Add a per-IP sliding-window rate limiter on `POST /` (configurable via `POST_RATE_LIMIT`, e.g. `20/min`).
  2. Put `probe()` behind a bounded concurrency semaphore (`MAX_CONCURRENT_PROBES=4`).
  3. Cap total queued download jobs (`MAX_DOWNLOAD_QUEUE=25`) and deduplicate identical in-flight `(url, downloadMode, videoQuality, audioFormat)` jobs.
- **UAC:**
  - Submitting the exact same URL + options twice while the first is still queued/downloading returns the existing tunnel/job instead of spawning a second `yt-dlp` download.
  - Exceeding per-IP rate limit returns `429 error.api.fetch.rate`.
  - **Smoke check:** Verify duplicate-URL dedupe and rate limit in `scripts/smoke.mjs`.

### `VPD-005` — Server Host Browser Cookie Leak (`cookiesFromBrowser`) in Public Mode
- **Where:** `apps/api/src/config.ts`, `apps/api/src/routes/download.ts`, `apps/api/src/media/ytdlp.ts`
- **Bug:** Any remote caller can send `"cookiesFromBrowser": "chrome"` in `POST /`, causing `yt-dlp` to read the **host machine's** browser cookies.
- **Fix:** Introduce `APP_MODE=local | public` (and `ALLOW_BROWSER_COOKIES=true|false`, automatically `false` when `APP_MODE=public`). Force `cookiesFromBrowser = "none"` or reject with `403` when disabled.
- **UAC:**
  - When `APP_MODE=public` (or `ALLOW_BROWSER_COOKIES=false`), `cookiesFromBrowser` is never passed to `yt-dlp` regardless of request body.
  - Settings UI hides/disables the browser cookies picker when the API reports it disabled.

### `VPD-006` — Windows Cross-Drive Path Escape in `createLocalStorage`
- **Where:** `apps/api/src/storage/adapters.ts` (line 26)
- **Bug:** `if (path.relative(root, full).startsWith(".."))` fails on Windows when `key` targets another drive letter (e.g. `D:\secret.txt` while `root` is `C:\...\media`): `path.relative` returns `"D:\\secret.txt"`, which does **not** start with `".."`, allowing escape outside `mediaDir`.
- **Fix:** Check `const rel = path.relative(root, full); if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(...)`.
- **UAC:**
  - `createLocalStorage("C:\\app\\media").localPath("D:\\evil.mp4")` and `"..\\secret.mp4"` both throw.
  - Normal keys (`"clip.mp4"`, `"sub/clip.mp4"`) resolve safely inside `root`.
  - **Smoke check:** Add unit assertion for Windows drive-letter & `..` traversal in `scripts/smoke.mjs`.

---

## P1 — High Reliability, Crashes & Memory Leaks

### `VPD-007` — Unhandled `URIError` (HTTP 500) on Malformed Percent-Encoding in API Routes
- **Where:** `apps/api/src/routes/app.ts` (lines 37, 42, 46, 62, 79, 91, 165)
- **Bug:** `decodeURIComponent(...)` is called without `try/catch` on every route param (`:id`) and on the `x-filename` header in `/api/remux`. Sending `/api/media/%ZZ` or `x-filename: %E0%A4%A` throws `URIError` and returns `500` instead of `400`.
- **Fix:** Add a `safeDecode(raw)` helper returning `null` on `URIError`, and reply `400` (`error.api.invalid_body`) whenever decoding fails.
- **UAC:**
  - `GET /api/media/%ZZ`, `POST /api/jobs/%ZZ/cancel`, and `POST /api/remux` with `x-filename: %ZZ` all return `400` (never `500`).
  - **Smoke check:** Add malformed-URI route checks to `scripts/smoke.mjs`.

### `VPD-008` — Frontend White-Screen Crash on Malformed Hash Route
- **Where:** `apps/web/src/lib/router.ts` (line 21)
- **Bug:** `second ? decodeURIComponent(second) : null` throws an uncaught `URIError` if a user opens a broken hash URL like `#/player/%E0%A4%A`, crashing the React app before render.
- **Fix:** Wrap `decodeURIComponent` in `try/catch` (falling back to raw `second` or `null`).
- **UAC:**
  - Navigating to `#/player/%ZZ` renders the normal "couldn't find this item" state instead of crashing the page.

### `VPD-009` — Expired Tunnel Still Usable for Up to 60s + Unverified `POST /api/tunnels/:id/start`
- **Where:** `apps/api/src/tunnels.ts` (lines 41–51), `apps/api/src/routes/app.ts` (lines 45–53)
- **Bug:**
  1. `verifyTunnel` checks `tunnel.exp !== exp` but **never checks `tunnel.exp < Date.now()`**, so expired tunnels remain downloadable until the 60s cleanup timer fires.
  2. `getTunnel(id)` used by `POST /api/tunnels/:id/start` neither checks expiry nor verifies the HMAC signature.
- **Fix:** Check `if (tunnel.exp < Date.now()) { tunnels.delete(id); return { ok: false, status: 404 }; }` inside both `verifyTunnel` and `getTunnel`, and pass/verify `exp` + `sig` on `/api/tunnels/:id/start` (or require auth).
- **UAC:**
  - Requesting `GET /tunnel` or `POST /api/tunnels/:id/start` 1ms past `exp` immediately returns `404`/`410`.

### `VPD-010` — Unbounded Memory Leaks in `JobQueue`, `enhanceHitsByIp`, and `sseClients`
- **Where:** `apps/api/src/queue/jobs.ts` (`this.jobs`, `this.tunnels`), `apps/api/src/media/enhance.ts` (`enhanceHitsByIp`), `apps/api/src/routes/app.ts` (`sseClients`)
- **Bug:**
  - Completed/failed/cancelled jobs remain in `this.jobs` and `this.tunnels` forever.
  - `enhanceHitsByIp` retains an entry for every unique IP that ever called enhance.
  - `sseClients` has no max client limit and does not guard `client.write()` errors on dead sockets.
- **Fix:**
  - Evict terminal jobs older than 1 hour (or cap terminal history to last 200 jobs).
  - Prune stale IP entries in `enhanceHitsByIp` on a periodic `.unref()` sweep.
  - Cap `sseClients` (e.g. max 200 connections) and wrap `client.write()` in `try/catch` that deletes broken sockets.
- **UAC:**
  - Running 500 sequential jobs keeps `queue.list().length <= 200` for terminal jobs.
  - Abruptly closing an SSE socket cleans up its interval and removes it from `sseClients` without crashing broadcasts.

### `VPD-011` — Windows Orphan Process Leak & Unbounded Output Buffer in `media/proc.ts`
- **Where:** `apps/api/src/media/proc.ts` (lines 23–25)
- **Bug:** On timeout, `child.kill()` on Windows only terminates the wrapper process, leaving nested `yt-dlp` / `ffmpeg` / `python` children alive. Also `stdout`/`stderr` accumulate without a byte cap.
- **Fix:** Use `taskkill /pid <pid> /T /F` on Windows (matching `killTree` in `jobs.ts`) on timeout, and cap stderr/stdout capture (e.g. 16 MB for `-J` stdout, 64 KB tail for stderr).
- **UAC:**
  - Timed-out `run()` calls leave zero surviving child processes on Windows.

### `VPD-012` — `media/` Folder Changes Invisible Until Server Restart
- **Where:** `apps/api/src/storage/library.ts` (`syncMediaDir`), `apps/api/src/index.ts` (line 36)
- **Bug:** `syncMediaDir()` only runs once at API startup. Files manually moved into `media/` (or removed externally) never appear or disappear in `GET /api/media` until restart.
- **Fix:** Add a debounced `fs.watch(config.mediaDir)` (plus a `POST /api/media/sync` endpoint or automatic lightweight mtime check on `GET /api/media`).
- **UAC:**
  - Dropping an `.mp4` into `media/` makes it appear in `GET /api/media` within 2 seconds without restarting `apps/api`.
  - Deleting a file directly from `media/` removes its stale catalog row cleanly.

---

## P2 — Medium UX, State Sync & Routing Bugs

### `VPD-013` — Library Page Does Not Auto-Refresh When Downloads or Upscales Finish
- **Where:** `apps/web/src/features/library/LibraryPage.tsx`, `apps/web/src/features/enhance/EnhanceDialog.tsx`
- **Bug:** `LibraryPage` only refreshes on mount and `window.focus`. When an upscale or download completes while the user is already viewing `LibraryPage`, the new item doesn't show up until they click Refresh. Also `EnhanceDialog` does not call `track(res.id)`, so `autoSave` skips finished upscales.
- **Fix:** Subscribe to `useQueue().jobs` in `LibraryPage` and re-fetch whenever a job transitions to `"done"`; call `track(res.id)` in `EnhanceDialog.start()`.
- **UAC:**
  - Starting an upscale from `LibraryPage` automatically inserts the finished upscaled video into the list the moment the job hits `"done"`.

### `VPD-014` — `SettingsPage` `LangInput` Stays Stale After "Reset All Settings" + Unprotected `localStorage`
- **Where:** `apps/web/src/features/settings/SettingsPage.tsx` (line 87), `apps/web/src/lib/settings.ts` (lines 48, 54)
- **Bug:**
  1. `LangInput` copies `s[name]` into local `useState(s[name] ?? "")` once and never syncs when `resetSettings()` runs, leaving old text in the input box.
  2. `localStorage.setItem` / `removeItem` in `settings.ts` lack `try/catch` and can throw in strict privacy/incognito modes.
- **Fix:** Sync `draft` via `useEffect(() => setDraft(s[name] ?? ""), [s[name]])` (or upgrade to the 60+ language dropdown from `docs/downloader-roadmap.md`), and guard all `localStorage` calls in `settings.ts`.
- **UAC:**
  - Typing `en` in subtitles, switching tabs or clicking **reset all settings** immediately clears the input back to placeholder `"none"`.

### `VPD-015` — Queue Panel Hidden on Player Route Causes Surprise Popup Later
- **Where:** `apps/web/src/App.tsx` (line 50), `apps/web/src/features/player/SuggestionRail.tsx` (line 55)
- **Bug:** Clicking **`save`** on a floating suggestion card inside `PlayerPage` calls `track(tid)` → sets `openQueueOnStart` (`open = true`), but `<QueueButton />` is unmounted while on `#/player`. Users see no queue progress in the player, and when they later navigate back to Library or Save, the queue drawer unexpectedly pops open.
- **Fix:** Either render a compact queue indicator inside `PlayerPage`'s header bar (or pass `{ openPanel: false }` to `track(id, { openPanel: false })` when triggered from inside the Player).
- **UAC:**
  - Clicking **`save`** on a floating side-card shows inline `"queued ✓"` + OSD feedback without causing a delayed pop-up when navigating back to Library.

### `VPD-016` — `SavePage` URL Normalization & `PickerDialog` Unthrottled "Save All"
- **Where:** `apps/web/src/features/downloader/SavePage.tsx` (lines 96, 183)
- **Bug:**
  1. `<input type="url">` rejects pasted links missing `https://` (e.g. `youtu.be/abc` or `dailymotion.com/video/xc0jn9u`).
  2. Clicking **"save all"** on a 100-item playlist fires 100 simultaneous `fetch` calls via `forEach`.
  3. Playlist entries in `routes/download.ts` line 71 pass raw `entry.title` as `filename` without sanitization or extension.
- **Fix:** Change input to `type="text"` and auto-prepend `https://` if scheme is missing before calling `requestMedia`; queue **"save all"** sequentially (or in batches of 3); sanitize playlist entry filenames cleanly.
- **UAC:**
  - Pasting `dailymotion.com/video/xc0jn9u` (no `https://`) submits cleanly and starts downloading.
  - Clicking **"save all"** on a multi-item picker adds items smoothly without flooding the network tab.

### `VPD-017` — `QueuePanel` Silent Retry Failure & `api.ts` Swallowed HTTP Errors
- **Where:** `apps/web/src/features/queue/QueuePanel.tsx` (lines 62, 71), `apps/web/src/lib/api.ts` (lines 40–46, 82–93)
- **Bug:**
  - Clicking **retry** on an errored job whose tunnel expired silently fails (`catch(() => {})`) and never re-tracks the job for `autoSave`.
  - `deleteMedia`, `updateMedia`, `cancelJob`, `removeJob` don't check `res.ok`, so UI believes a failed `DELETE` succeeded.
  - `navigate(\`/player/${job.mediaId}\`)` doesn't `encodeURIComponent(job.mediaId)`.
- **Fix:** Throw on `!res.ok` in `api.ts` mutating helpers; on retry in `QueuePanel`, if `startTunnelJob` returns 404 (expired), re-submit via `requestMedia(buildRequest(job.url, getSettings()))` so retry ALWAYS works even hours later!
- **UAC:**
  - Retrying a failed download after tunnel expiry re-probes and starts a fresh download seamlessly.
  - A failed `deleteMedia` surfaces the error banner in `LibraryPage` instead of falsely removing the card.

### `VPD-018` — Missing `extractorId` & `uploader` in Catalog + Unescaped SQLite `LIKE`
- **Where:** `apps/api/src/routes/download.ts` (line 85), `apps/api/src/queue/jobs.ts` (line 289), `apps/api/src/storage/adapters.ts` (lines 145–153)
- **Bug:**
  - `probe()` extracts `info.id`, and `yt-dlp` provides `info.uploader`, but neither is stored on `Tunnel` or passed to `registerFile()` — leaving `extractorId` and `uploader` `null` in SQLite (weakening Library search and `SuggestionRail` same-channel matching!).
  - `listMedia()` builds `LIKE %query%` without escaping `%`/`_` and ignores `filter.tags`.
- **Fix:** Pass `extractorId` and `uploader` from `probe()` → `Tunnel` → `registerFile()`, escape `%`/`_` with `ESCAPE '\'` in SQLite `LIKE`, and include `tags LIKE ?` in search.
- **UAC:**
  - Downloaded videos store populated `extractorId` and `uploader` in `GET /api/media/:id`.
  - Searching `"100%"` in Library only matches titles containing `"100%"` (not every row).

---

## P3 — Public Scale & Operational Polish

### `VPD-019` — Host Header Poisoning in Generated `/tunnel` URLs
- **Where:** `apps/api/src/routes/download.ts` (`baseUrl`, line 19)
- **Bug:** When `API_URL` is unset, `baseUrl(req)` reflects `req.headers.host` directly into `InstanceInfo.clipdeck.url` and signed `/tunnel` URLs. Behind a reverse proxy or on the public internet, an attacker can spoof `Host: evil.com`.
- **Fix:** Validate `req.headers.host` against an allowlist (`^[a-zA-Z0-9.-]+(:\d+)?$`) and log a startup warning (or require `API_URL`) when `APP_MODE=public`.
- **UAC:**
  - Sending `Host: evil.com/inject` falls back to `config.host:config.port` or configured `API_URL`.

### `VPD-020` — Silent Fallback on Unimplemented Storage / Catalog / Vector Providers
- **Where:** `apps/api/src/storage/adapters.ts` (lines 190–205), `apps/api/src/routes/app.ts` (`/api/health`)
- **Bug:** Setting `STORAGE_PROVIDER=s3` or `CATALOG_DB_PROVIDER=postgres` silently falls back to local disk + SQLite with only a console warning, which could surprise an operator deploying publicly.
- **Fix:** Report active `{ storage, catalog, vector, appMode }` in `GET /api/health` and fail fast on startup if `STRICT_PROVIDERS=true` (or `APP_MODE=public`) and an unimplemented provider is requested.
- **UAC:**
  - `GET /api/health` includes `{ providers: { storage, catalog, vector }, mode }`.
  - Starting with `APP_MODE=public` and an unimplemented provider exits non-zero with a clear message.
