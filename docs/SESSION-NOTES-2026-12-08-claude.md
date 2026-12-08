# Session notes: Claude Code, 2026-12-08 (written before /compact)

Durable record of the Claude Code session that built v0.1 of the app. If you are an agent picking this up,
read this file plus `AGENTS.md`, `docs/HANDOFF-gemini.md`, `docs/api.md` and `docs/cobalt-parity-roadmap.md`.

---

## 1. Where this project came from (session lineage)

Antigravity (Gemini) transcripts live at `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`.

| Session | Tool | What happened |
|---|---|---|
| `94ef6d89-5cd2-4a94-829c-a2e8a0a960fe` | Antigravity/Gemini | Downloaded Dailymotion `xc2hhzu` with yt-dlp (needed `curl_cffi` for impersonation; max quality offered is `hls-480` = 464x824). File was fragmented MP4 (`iso5`, `nb_frames=N/A`) → couldn't seek in Windows Media Player → remuxed with `ffmpeg -c copy -movflags +faststart`. Then built v0: `player.html`, `server.py` (port 8765), `Launch Player & Downloader.bat`, and moved everything from `Desktop\PSC` to this folder. |
| `32605b27-2c1d-45cd-9866-7479a8cc83c9` | Antigravity/Gemini | Cobalt.tools feature research → recommended pnpm TS monorepo (`apps/web`, `apps/api`, `packages/shared`); user said "We will let claude do it"; user asked for BYO DB / vector DB idea + scaffold "like HitchKa under PSC" (docs/ + apps/). Gemini wrote README, AGENTS.md, CLAUDE.md, .gitignore, .env.example, package.json, pnpm-workspace.yaml, docs/*, and empty app scaffolds. |
| `4dfd55da-8f76-47e8-a156-0b8b5a7a0567` | Antigravity `/btw` side thread | Only asked for its session IDs. |
| `10c53e0e-eef3-48ed-b585-54db7dfd8882` | **Claude Code (this session)** | Built the real app (API + web shell/save/queue/settings + scripts), wrote the Gemini handoff; Gemini (parallel) built player/library/remux/info pages + docs/api.md + Launch App.bat. |

---

## 2. The user's requests in this session (verbatim)

1. "Read and inges this folder and agy window about thsui video player "This chat (/btw side thread) session ID: 4dfd55da-8f76-47e8-a156-0b8b5a7a0567 / Parent conversation session ID: 32605b27-2c1d-45cd-9866-7479a8cc83c9""
2. (with a screenshot of cobalt.tools: left sidebar save / remux β / settings / donate / updates / about; center mascot, link input with clear X and submit, auto / audio / mute buttons, paste button, "supported services" at top, "by continuing, you agree to terms and ethics of use" footer)
   "Aight read the shiz as to what my plan was now let us build this real quick app and do it's purpose having all the functionality of cobalt ability to download whatever and then yeah  the donate the settings the about and whatnot"
3. (with screenshots of cobalt's supported-services popover (bilibili, bluesky, dailymotion, facebook, instagram, loom, ok, pinterest, newgrounds, reddit, rutube, snapchat, soundcloud, streamable, tiktok, tumblr, twitch clips, twitter, vimeo, vk + disclaimer) and its "processing queue BETA" panel with a top-right download button)
   "Find the jso nquery and all api of cobalt and so we also redo and have texactly like it"
4. "I got neon gemini agy can you give him stuff so we can fast forward the work stuff thay ouc an let him work as you do on other stuff too"
5. "Make it so as well I can see a lot of writes why is that but yeah just make it so the stuff we are doing all the tools processs if there are stuff for you to make the mdeterministic and in code and without usage of quota do SO make every stuff we do already in prep for the future shiz where havign to  have stuff are determinsitic or barely using your quota already"
6. "Take all cached stuff or made noted down verbatim or something of summary verbatim before I do my /compact"

Earlier standing request (from Gemini session 94ef6d89): "note that next time too if it is like that then cater to make ti so i can skip it soon" → always auto-remux fragmented downloads.

---

## 3. Decisions made

- **Stack:** pnpm 9 workspace; `apps/api` = plain `node:http` + TypeScript run by `tsx` (zero runtime deps); `apps/web` = React 19 + Vite 7, plain CSS (no Tailwind), hash router (no react-router); `packages/shared` = TS source imported directly (no build step).
- **Ports:** API `127.0.0.1:9000` (cobalt's default), web `127.0.0.1:5173`. v0 Python server stays on 8765, untouched.
- **API contract = cobalt's exactly** (see §5). Extensions only as extra optional body keys (`cookiesFromBrowser`, `remuxFragmented`) or under `/api/*`.
- **Tunnel semantics differ deliberately:** cobalt proxies live; we start the yt-dlp job immediately on `POST /`, download into `media/` (library), and `GET /tunnel` waits for the job then streams the finished file with Range + Content-Disposition. Picker items are lazy tunnels (job starts on `GET /tunnel` or `POST /api/tunnels/:id/start`).
- **Storage:** local folder `./media` + SQLite catalog `./data/catalog.db` via built-in `node:sqlite` (Node ≥ 22.5). Vector provider = noop. Adapter interfaces in `packages/shared/src/storage.ts` (`StorageProvider` gained `localPath(key)` for zero-copy Range streaming). Files dropped into `media/` by hand are auto-registered on API start (`syncMediaDir`), rows for deleted files are removed.
- **Branding:** layout/features follow cobalt, but **no cobalt name, `>>` logo, cat mascot art or copy**. Own logo (rounded square + play triangle), own wording. cobalt is AGPL-3.0; no code copied, only the public API contract.
- **Defaults:** cobalt's defaults (`videoQuality 1080`, `audioFormat mp3`, `audioBitrate 128`, `filenameStyle basic`, `youtubeVideoCodec h264`, …). App extras: `autoSave: true` (cobalt-like: also saves a copy to the browser Downloads; library copy always kept), `openQueueOnStart: true`, `remuxFragmented: true`, theme `auto`.
- `DURATION_LIMIT` default 0 (unlimited, the user wants "download whatever"). `TUNNEL_LIFESPAN` 3600s. `MAX_CONCURRENT_DOWNLOADS` 2.
- **Work split with Gemini** (`docs/HANDOFF-gemini.md`): Gemini owns `features/player|library|remux|info`, `docs/api.md`, `Launch App.bat`; Claude owns `apps/api/**`, `packages/shared/**`, `apps/web/src/{App,main,styles}`, `lib/**`, `components/**`, `features/{downloader,queue,settings}`, root package.json, scripts.
- **Deterministic-first** (user's explicit wish): every repeatable check is a script (§7). AGENTS.md §3 makes `pnpm verify` mandatory and says new endpoints get a smoke check in the same change.

---

## 4. File map (what exists now)

```
apps/api/src/
  index.ts              http server, routing, CORS, syncMediaDir on boot
  config.ts             env (process.loadEnvFile .env.local/.env), paths, defaults
  http.ts               sendJson, readJson, serveFile (Range incl. suffix ranges), contentDisposition, MIME, CORS
  tunnels.ts            in-memory signed tunnels (HMAC id.exp), verify, expiry sweep
  routes/cobalt.ts      GET / , POST / , POST /session , GET /tunnel
  routes/app.ts         /api/health, /api/jobs(+events SSE, cancel, delete), /api/tunnels/:id/start, /api/media(+stream, PATCH, DELETE), /api/remux
  queue/jobs.ts         JobQueue (EventEmitter): bounded concurrency, yt-dlp spawn + progress parse, ffprobe → strip audio (mute) → remux if fragmented → registerFile; cancel kills tree (taskkill /T /F on Windows)
  media/ytdlp.ts        formatArgs (cobalt → yt-dlp mapping), probe (-J --flat-playlist), classifyError (stderr → error codes), downloadArgs
  media/filename-templates.json   output templates per filenameStyle (video/audio); smoke renders all of them
  media/ffmpeg.ts       ffprobe summary (fragmented detection), remuxFaststart, stripAudio, remuxTo
  media/proc.ts         run() helper, child env (PYTHONUTF8)
  storage/adapters.ts   local storage, SQLite catalog, noop vector, `stores` bundle
  storage/library.ts    registerFile, syncMediaDir, MEDIA_EXTS
packages/shared/src/
  cobalt.ts             enums, CobaltRequest, COBALT_DEFAULTS, response types, ERROR_CODES + ERROR_MESSAGES, parseCobaltRequest (strict)
  jobs.ts               Job, JobStatus, JobEvent
  media.ts              MediaItem, PlayerPreferences, etc. (Gemini scaffold)
  services.ts           FEATURED_SERVICES (21 incl. youtube), serviceFromUrl
  storage.ts            StorageProvider / CatalogRepository / VectorIndexProvider interfaces
apps/web/src/
  main.tsx, App.tsx, styles.css (tokens + shared classes), lib/{api,router,settings}.ts, components/{Sidebar,icons}.tsx
  features/downloader/  SavePage (omnibox, modes, paste, services popover, picker dialog, error banner)
  features/queue/       QueueContext (SSE subscribe, auto-save tracked jobs), QueuePanel (fab + panel)
  features/settings/    SettingsPage tabs: appearance, video, audio, metadata, advanced (+ instance info, reset)
  features/player|library|remux|info/   ← Gemini
scripts/  lib.mjs, doctor.mjs, update-tools.mjs, smoke.mjs, verify.mjs
docs/     README, architecture, decisions, cobalt-features, player-spec, storage-and-vectordb (Gemini scaffold),
          api.md + cobalt-parity-roadmap.md (Gemini), HANDOFF-gemini.md, this file
root      package.json, pnpm-workspace.yaml, .env.example, .gitignore, README.md, AGENTS.md, CLAUDE.md,
          Launch App.bat (new app), v0: player.html, server.py, Launch Player & Downloader.bat, Racing Hearts …mp4
```

---

## 5. cobalt API spec (from imputnet/cobalt `docs/api.md`, fetched this session; field names/enums exact)

- Hosted instances (api.cobalt.tools) are bot-protected, not for other projects. Self-host instead.
- All endpoints except `GET /` are rate limited (`RateLimit-*` headers, draft-polli-ratelimit-headers-02). **We don't send these yet.**
- Auth header `Authorization: <scheme> <token>`; schemes `Api-Key <key>` and `Bearer <JWT>` (JWT from `POST /session` after Cloudflare Turnstile). Error code pattern `api.auth.<method>.missing`.

**POST /**: headers `Accept: application/json`, `Content-Type: application/json`. Only `url` required.

| key | type | values | default |
|---|---|---|---|
| url | string | | required |
| audioBitrate | string | 320, 256, 128, 96, 64, 8 | 128 |
| audioFormat | string | best, mp3, ogg, wav, opus | mp3 |
| downloadMode | string | auto, audio, mute | auto |
| filenameStyle | string | classic, pretty, basic, nerdy | basic |
| videoQuality | string | max, 4320, 2160, 1440, 1080, 720, 480, 360, 240, 144 | 1080 |
| disableMetadata | bool | | false |
| alwaysProxy | bool | | false |
| localProcessing | string | disabled, preferred, forced | disabled |
| subtitleLang | string | ISO 639-1 | none |
| youtubeVideoCodec | string | h264, av1, vp9 | h264 |
| youtubeVideoContainer | string | auto, mp4, webm, mkv | auto |
| youtubeDubLang | string | ISO 639-1 | none |
| convertGif | bool | | true |
| allowH265 | bool | | false |
| tiktokFullAudio | bool | | false |
| youtubeBetterAudio | bool | | false |
| youtubeHLS | bool | | false |

Responses (always JSON with `status`):
- `tunnel` / `redirect`: `{ status, url, filename }`
- `local-processing`: `{ status, type: merge|mute|audio|gif|remux, service, tunnel: string[], output: { type (mime), filename, metadata?: {album, composer, genre, copyright, title, artist, album_artist, track, date, sublanguage}, subtitles: bool }, audio?: { copy, format, bitrate, cover?, cropCover? }, isHLS? }`
- `picker`: `{ status, audio?, audioFilename?, picker: [{ type: photo|video|gif, url, thumb? }] }`
- `error`: `{ status, error: { code, context?: { service?, limit? } } }`

**POST /session**: Turnstile token in header `cf-turnstile-response` → `{ token, exp }` or error.
**GET /**: `{ cobalt: { version, url, startTime (unix ms string), turnstileSitekey?, services: string[] }, git: { commit, branch, remote } }`, not rate limited.
**GET /tunnel**: file stream; `Content-Length` when known, else `Estimated-Content-Length`; errors are HTTP status only: 200, 401, 403, 404, 429, 500.
Gaps in cobalt's doc: no full error-code list (ours in `packages/shared/src/cobalt.ts` follow cobalt's `error.api.*` naming), no request body for /session. The exact validation schema is cobalt's `/api/src/processing/schema.js` (not fetched).

**Our mapping notes:** we always answer `tunnel` (never `local-processing`/`redirect`). Accepted but **no-op**: `convertGif`, `youtubeHLS`, `tiktokFullAudio`, `localProcessing`, `alwaysProxy`, `youtubeDubLang`. `allowH265` accepted, no format filter yet. `POST /session` → `error.api.auth.not_configured`. Optional `API_KEY` env enforces `Api-Key`.

**cobalt → yt-dlp mapping (`media/ytdlp.ts`):**
- auto: `-f "bv*+ba/b" -S "res:<q>,vcodec:h264,ext:mp4:m4a"` (av1: `vcodec:av01,acodec:opus`; vp9: `vcodec:vp9,acodec:opus`); `--merge-output-format mp4/mkv` (h264) or `webm/mkv` (av1/vp9) or explicit container.
- mute: `-f "bv*/b"` (+ same `-S`), audio stripped afterwards with ffmpeg if present.
- audio: `-f ba/b -x --audio-format <fmt> [--audio-quality <br>K]` (+ `--embed-thumbnail` for mp3).
- `--embed-metadata` unless disableMetadata; subtitles `--write-subs --sub-langs <l>.* --embed-subs`; `--cookies-from-browser <b>`.
- Common: `--no-playlist --color never --no-mtime --windows-filenames -P media -P temp:data/tmp -o <template>`.
- Progress: `--newline --progress --progress-template "download:[vpd-progress] bytes|total|estimate|speed|eta"` + `--print "after_move:[vpd-file] %(filepath)s"`; both stdout and stderr are parsed.

---

## 6. Gotchas learned (don't relearn these)

1. **yt-dlp output templates: no parentheses inside a `%(...)` field.** `%(height& ({}p)|)s` → `ERROR: 'height& ({}p)|'` and every probe fails with `error.api.fetch.fail`. Put parens outside: `(%(height&{}p|source)s)`. Smoke now renders every template offline via `--load-info-json`.
2. **Planned filename from `-J`:** `filename`/`_filename` are NOT in `-J` output; use `requested_downloads[0].filename` (basename). Audio mode: swap the extension to the target format.
3. yt-dlp replaces `|` with fullwidth `｜` in filenames.
4. `--print` implies `--quiet`; `--progress` forces progress back; progress may arrive on stderr, so parse both streams.
5. **`pnpm doctor` is a pnpm built-in** (pnpm 12 shim on this machine), so our tool check is `pnpm tools:check`.
6. Windows: spawning `.cmd` shims needs `shell: true`; pass one joined command string to avoid Node DEP0190. The smoke test runs the API via `node apps/api/node_modules/tsx/dist/cli.mjs` (no shell). Kill trees with `taskkill /pid N /T /F`.
7. TS narrows `job.status` and keeps it across `await`, so use a `cancelled(job)` function call to re-read it.
8. React 19 types: no global `JSX` namespace, so use `ReactNode`.
9. `packages/shared` needs `typescript` devDep (or root) or `tsc` isn't found; TypeScript is now in root devDependencies.
10. Dailymotion: needs `curl_cffi`; only 380/480 HLS streams for `xc2hhzu`; HLS output is fragmented `iso5` and auto-remuxed.
11. yt-dlp is pip-installed (`Python312\Scripts\yt-dlp`), so update with pip, not `yt-dlp -U` (handled by `pnpm tools:update`). ffmpeg 9.0.2 is from winget Gyan.FFmpeg.

---

## 7. Deterministic commands (no AI quota)

| Command | Does |
|---|---|
| `pnpm dev` | api :9000 + web :5173 |
| `pnpm tools:check` | node ≥ 22.5, pnpm, yt-dlp, curl_cffi impersonation, ffmpeg, ffprobe, ports |
| `pnpm tools:update` | pip upgrade yt-dlp[default] + curl_cffi (or `yt-dlp -U` if standalone) |
| `pnpm typecheck` | all 3 packages |
| `pnpm smoke` | API on port 9137 with temp dirs: 8 filename templates, GET / shape, 4 error codes, /session, tunnel 404, CORS, media sync + ffprobe, Range 200/206/suffix, PATCH resume, remux (iso5 → isom), jobs |
| `pnpm smoke:online [url]` | + real `POST /` → `GET /tunnel` download (default: Dailymotion xc2hhzu at 360) + filename-matches-delivered-file check |
| `pnpm verify` | typecheck + smoke + vite build |

---

## 8. Verified status (end of this session)

- `pnpm verify` → ok (typecheck 3/3, all smoke checks, web build), run after Gemini's pages landed.
- `smoke:online` → POST / tunnel ✓, GET tunnel streamed 169.6 MB ✓, job done + in library ✓ (this run predated the requested_downloads filename fix; the fix was then confirmed by a direct POST: `pretty` + audio → `Racing Hearts - Full Series ｜ Melora Drama - Original screen (dailymotion).mp3`; job cancel ✓). The new "filename matches delivered file" online check hasn't had a full run yet.
- Gemini reports: player/library/remux/info pages done, docs/api.md, Launch App.bat; `pnpm -r typecheck` + build passed. **Claude has not reviewed Gemini's code yet** (PlayerPage.tsx is ~1056 lines).
- **Not yet clicked through in a real browser** (UI verified by typecheck/build only).

---

## 9. Open items / next steps

- Review Gemini's pages (player keyboard handling vs. global shortcuts, resume PATCH frequency, library delete confirm).
- Browser click-through: save → queue → auto-save → play; picker with a playlist URL; settings persistence; light theme.
- `DONATE_LINKS` in `features/info/content.ts` are TODO placeholders (user hasn't given links).
- Not implemented: RateLimit headers; `allowH265` filtering; `youtubeDubLang`; GIF conversion; `local-processing` responses; photo pickers (yt-dlp is video-focused, Instagram/TikTok image carousels won't picker as photos); S3 storage; Postgres/Supabase catalog; vector index (all adapters fall back with a console warning).
- Gemini's `docs/cobalt-parity-roadmap.md` lists prioritized gaps (backend pipeline, settings UX, player/storage).
- Existing `Racing Hearts … .mp4` sits at repo root for v0; move it into `media/` to see it in the new library.
- The folder is **not a git repo** yet (offered `git init`, not done).
- `docs/architecture.md`, `decisions.md` are Gemini's early scaffold and slightly out of date (say Fastify/Hono, port 8765 in places); `docs/api.md` is the accurate reference.
