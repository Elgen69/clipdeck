# Cobalt 11.x Parity Audit & Roadmap (Making Ours Better)

Audited directly against [`imputnet/cobalt`](https://github.com/imputnet/cobalt) (v11.x) vs. our current TypeScript monorepo (`apps/api`, `apps/web`, `packages/shared`).

> **License note:** `imputnet/cobalt` is licensed under **AGPL-3.0**. We use its public docs and feature set strictly as a behavioral reference and implement every capability cleanly on our own `yt-dlp` + `ffmpeg` + TypeScript stack — no AGPL source files or artwork copied.

---

## 1. Where We Already Beat Cobalt

| Capability | Cobalt 11.x | Our App |
|---|---|---|
| **YouTube SABR & PO-token resilience** | Breaks frequently on custom Node Innertube code | Powered by `yt-dlp` + `yt-dlp-ejs` + `curl_cffi` + `cookiesFromBrowser` + 1-command `pnpm tools:update` |
| **Site coverage** | 21 hardcoded extractors | Curated 21 featured + **1,000+ sites** via `yt-dlp` |
| **Custom Video Player** | None | Built-in keyboard-first player (draggable VSC speed pill, `A`/`D` ±0.1x, configurable skip, audio cluster, zoom/pan, PiP, saved resume) |
| **Persistent Library & Pluggable DB** | Stateless only | Local SQLite catalog + HTTP `206` Range streaming + adapter interfaces for Postgres / Supabase / S3 / Vector DB |
| **Auto-remux fragmented downloads** | Manual remux tab only | Automatic `ffprobe` check + lossless `ffmpeg -c copy -movflags +faststart` on every fragmented download **plus** manual Remux tab |
| **Deterministic verification** | Manual/CI | Offline `pnpm verify` (typecheck + 27 smoke tests + Vite build) |

---

## 2. Gaps From Cobalt 11.x To Implement Next

### Priority 1 — Backend Extraction & Media Pipeline (`apps/api/src/media/ytdlp.ts`)
1. **Square-cropped Audio Cover Art (YouTube & SoundCloud):**
   - Currently `--embed-thumbnail` only runs for `mp3` and doesn't crop 16:9 YouTube thumbnails.
   - **Upgrade:** Embed thumbnails for `mp3`, `opus`, `ogg`, and `best` (m4a/flac) when `!disableMetadata`, and run ffmpeg square center-crop (`crop='if(gt(ih,iw),iw,ih)':'if(gt(iw,ih),ih,iw)'`) so album art looks clean in every music player.
2. **Subtitles in `mute` Mode + Respect `disableMetadata`:**
   - Currently `ytdlp.ts` only embeds subtitles when `downloadMode === "auto"`.
   - **Upgrade:** Allow `subtitleLang` in both `auto` **and** `mute` modes (so users can save muted video + subtitles to save space), skip subtitles when `disableMetadata: true`, and also keep `.vtt` sidecar tracks so our custom Player can toggle subtitles on/off!
3. **YouTube Dub Track Selection & Avoiding Accidental AI Dubs:**
   - Currently `youtubeDubLang` is parsed & stored in settings, but not mapped into `yt-dlp` args.
   - **Upgrade:** When `youtubeDubLang` is unset/`"original"`, prefer original non-dubbed audio (`ba[format_note*=original]/ba`) so YouTube AI auto-dubs aren't accidentally selected; when a specific language is chosen, target `ba[language^=<lang>]/ba`.
4. **Wire Real Behavior for `allowH265`, `youtubeHLS`, `convertGif`, `tiktokFullAudio`:**
   - `allowH265`: permit `hevc`/`h265` in `-S` sort when enabled, deprioritize/exclude when disabled.
   - `youtubeHLS`: honor `proto:m3u8` sort preference (and gate deprecated HLS preference cleanly via env if desired).
   - `convertGif`: convert short muted/GIF clips via ffmpeg 2-pass palette (`palettegen` / `paletteuse`) when requested.
   - `tiktokFullAudio`: map to TikTok original sound extraction flags when available.
5. **Backwards-compatible `localProcessing` boolean parsing:**
   - Accept boolean `true`/`false` alongside `"disabled" | "preferred" | "forced"` in `parseCobaltRequest` (matching Cobalt 11.2 compatibility).

### Priority 2 — Settings & Web UX Polish (`apps/web/src/features/settings/` & `lib/`)
1. **Rich Subtitle & Audio Dub Language Dropdowns:**
   - Replace the bare 3-char `LangInput` with a searchable/native dropdown listing top languages first (`en, es, pt, fr, ru, zh, vi, hi, bn, ja`) followed by 60+ ISO-639-1 languages formatted with `Intl.DisplayNames` (plus `"none"` / `"original"`).
2. **Live Filename Preview (Video + Audio):**
   - Show live preview for both video and audio output styles (`classic`, `basic`, `pretty`, `nerdy`) right inside Metadata settings.
3. **Custom Instance URL & API Key (`Instances` settings tab):**
   - Let users point the frontend at any self-hosted API URL + optional `Api-Key` header right from Settings (with safety warning + connection test).
4. **Settings Import / Export JSON & Clear Storage (`Advanced` tab):**
   - One-click export settings to `.json`, import settings from `.json`, and clear local storage.
5. **Accessibility & Debug Tabs:**
   - Accessibility: `reduceMotion`, `reduceTransparency`, `dontAutoOpenQueue`.
   - Debug / Diagnostics: live `yt-dlp`, `ffmpeg`, `ffprobe`, `curl_cffi` versions from `/api/health` (or `/api/diagnostics`) + one-click library rescan.
6. **Optional i18n Framework:**
   - Lightweight typed dictionary + browser locale detection (`autoLanguage`), RTL layout support.

### Priority 3 — Player & Storage Upgrades (Going Beyond Cobalt)
1. **Player Subtitle Overlay:** Render saved `.vtt` subtitle tracks inside `PlayerPage.tsx` with a subtitle toggle (`C` key).
2. **In-App Storage & Vector DB Settings Tab:** View media folder path, SQLite catalog size, and plug in external Postgres/Supabase, S3/R2, or Vector DB (pgvector/Qdrant/LanceDB) credentials + "index library" backfill trigger.
3. **Dynamic Env Reload / Tool Auto-Update Endpoint:** Expose `pnpm tools:check` status in Settings so users immediately see when `yt-dlp` needs updating after a site breaks.
