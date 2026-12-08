# API Reference

`apps/api` exposes the **ClipDeck HTTP API** on `http://127.0.0.1:9000` (default) backed by local `yt-dlp` and `ffmpeg`, plus endpoints under `/api/*` for the processing queue, local library, range streaming, upscaling, voice matching, and lossless remuxing.

TypeScript source of truth for all schemas:
- [`packages/shared/src/download.ts`](../packages/shared/src/download.ts)
- [`packages/shared/src/jobs.ts`](../packages/shared/src/jobs.ts)
- [`packages/shared/src/media.ts`](../packages/shared/src/media.ts)

---

## General Conventions

- **Headers:** Send `Accept: application/json` and `Content-Type: application/json` for JSON endpoints.
- **CORS:** Enabled for local web clients. Preflight `OPTIONS` returns `204`.
- **Optional Auth (`POST /`):** If `API_KEY` is configured on the server, pass `Authorization: Api-Key <key>`. When unset (default for local use), no auth header is required.

---

## Core Endpoints

### `GET /` — Instance Info

Returns server metadata, startup timestamp, and the curated list of featured services (actual extraction uses `yt-dlp` and supports many more sites).

**Response `200 OK` (`InstanceInfo`):**
```json
{
  "clipdeck": {
    "version": "0.1.0",
    "url": "http://127.0.0.1:9000",
    "startTime": "1796670000000",
    "services": ["bilibili", "bluesky", "dailymotion", "instagram", "tiktok", "twitter", "vimeo", "youtube"]
  },
  "git": {
    "commit": "unknown",
    "branch": "main",
    "remote": "local"
  }
}
```

---

### `POST /` — Request Media Download

Probes the given URL via `yt-dlp`, validates options, and returns either a `tunnel` (single media item, queued for download immediately), a `picker` (playlists / multi-entry posts), or an `error`.

#### Request Body (`DownloadRequest`)

Only `url` is required. Unknown enum values or wrong types return `400` with `error.api.invalid_body`.

| Field | Type | Default | Allowed / Notes |
|---|---|---|---|
| `url` *(required)* | `string` | — | Valid `http://` or `https://` media URL |
| `downloadMode` | `string` | `"auto"` | `"auto"`, `"audio"`, `"mute"` |
| `videoQuality` | `string` | `"1080"` | `"max"`, `"4320"`, `"2160"`, `"1440"`, `"1080"`, `"720"`, `"480"`, `"360"`, `"240"`, `"144"` |
| `audioFormat` | `string` | `"mp3"` | `"best"`, `"mp3"`, `"ogg"`, `"wav"`, `"opus"` |
| `audioBitrate` | `string` | `"128"` | `"320"`, `"256"`, `"128"`, `"96"`, `"64"`, `"8"` (kb/s) |
| `filenameStyle` | `string` | `"basic"` | `"classic"`, `"pretty"`, `"basic"`, `"nerdy"` |
| `disableMetadata` | `boolean` | `false` | Strip embedded container metadata when `true` |
| `alwaysProxy` | `boolean` | `false` | Accepted for client compatibility (local server always downloads & serves via tunnel) |
| `localProcessing` | `string` | `"disabled"` | `"disabled"`, `"preferred"`, `"forced"` |
| `subtitleLang` | `string` | *(unset)* | ISO 639-1 / BCP-47 tag (e.g. `"en"`, `"en-US"`) |
| `youtubeVideoCodec` | `string` | `"h264"` | `"h264"`, `"av1"`, `"vp9"` |
| `youtubeVideoContainer` | `string` | `"auto"` | `"auto"`, `"mp4"`, `"webm"`, `"mkv"` |
| `youtubeDubLang` | `string` | *(unset)* | ISO 639-1 language tag for dubbed audio track |
| `convertGif` | `boolean` | `true` | Convert short GIF-like clips where applicable |
| `allowH265` | `boolean` | `false` | Permit HEVC / H.265 streams |
| `tiktokFullAudio` | `boolean` | `false` | Prefer original sound track on TikTok |
| `youtubeBetterAudio` | `boolean` | `false` | Prefer highest-bitrate YouTube audio stream |
| `youtubeHLS` | `boolean` | `false` | Allow HLS manifest formats on YouTube |
| `cookiesFromBrowser` *(extension)* | `string` | `"none"` | `"none"`, `"chrome"`, `"edge"`, `"firefox"`, `"brave"`, `"opera"`, `"vivaldi"` — passes `--cookies-from-browser` to `yt-dlp` |
| `remuxFragmented` *(extension)* | `boolean` | `true` | Automatically runs lossless `ffmpeg -c copy -movflags +faststart` when `ffprobe` detects fragmented MP4 (`iso5`/`iso6`/`dash` or missing `nb_frames`) |

#### Responses

- **`tunnel` (`200 OK`):** Single item started in the background queue.
  ```json
  {
    "status": "tunnel",
    "url": "http://127.0.0.1:9000/tunnel?id=<id>&exp=<ms>&sig=<hmac>",
    "filename": "Example Video.mp4"
  }
  ```
- **`picker` (`200 OK`):** Multiple items (playlist or carousel). Each item's `url` is a signed `/tunnel` URL.
  ```json
  {
    "status": "picker",
    "picker": [
      {
        "type": "video",
        "url": "http://127.0.0.1:9000/tunnel?id=<id>&exp=<ms>&sig=<hmac>",
        "thumb": "https://...",
        "title": "Episode 1"
      }
    ]
  }
  ```
- **`error` (`400` / `401`):**
  ```json
  {
    "status": "error",
    "error": {
      "code": "error.api.content.video.live",
      "context": { "service": "youtube" }
    }
  }
  ```

---

### `GET /tunnel` (and `HEAD /tunnel`) — Download Signed Tunnel

Verifies the HMAC signature and expiration query parameters (`id`, `exp`, `sig`). Starts the download job if not already running, waits until completion, and streams the finished file as an attachment (`Content-Disposition: attachment`) with full HTTP `Range` (`206 Partial Content`) support.

- `401` / `403` / `410` — missing, invalid, or expired tunnel signature
- `429` — upstream rate-limited (`error.api.fetch.rate`)
- `500` — download job failed

---

### `POST /session` — Turnstile Session (Not Configured)

Local instances do not use Turnstile session tokens. Always returns `400`:
```json
{
  "status": "error",
  "error": { "code": "error.api.auth.not_configured" }
}
```

---

## Application Extensions (`/api/*`)

### `GET /api/health`
Returns server health and configured media directory.
```json
{ "ok": true, "version": "0.1.0", "mediaDir": "C:\\...\\media" }
```

### Processing Queue

- **`GET /api/jobs`** — Returns `{ "jobs": Job[] }` snapshot of current and recent jobs.
- **`GET /api/jobs/events`** — Server-Sent Events (`text/event-stream`) feed pushing `JobEvent` JSON frames:
  - Initial frame: `{ "type": "snapshot", "jobs": Job[] }`
  - Incremental frames: `{ "type": "update", "jobs": [Job] }` and `{ "type": "remove", "jobs": [Job] }`
  - Keepalive comment `: ping` sent every 20 seconds.
- **`POST /api/jobs/:id/cancel`** — Cancels a queued or running job (`200` with updated `Job`, or `404`).
- **`DELETE /api/jobs/:id`** — Removes a finished/cancelled/errored job entry from the queue (`204`, or `404`).
- **`POST /api/tunnels/:id/start`** — Enqueues a tunnel (for example, an item picked from a `picker` response) without blocking on the file download (`200` with `Job`, or `404`).

### Media Library & Streaming

- **`GET /api/media?q=`** — Lists saved `MediaItem[]` from the catalog repository, optionally filtered by search query `q`. Returns `{ "items": MediaItem[] }`.
- **`GET /api/media/:id`** — Fetches a single `MediaItem` (`200`, or `404`).
- **`PATCH /api/media/:id`** — Updates mutable fields (`{ resumeSec?: number, tags?: string[], notes?: string | null }`). Returns the updated `MediaItem`.
- **`DELETE /api/media/:id`** — Permanently deletes the file from storage, removes the row from the catalog DB, and removes any vector index entries (`204`, or `404`).
- **`GET /api/media/:id/stream`** (and `HEAD`) — Streams the media file inline with `Accept-Ranges: bytes` and HTTP `206 Partial Content` for instant player seeking. Append `?download=1` to receive `Content-Disposition: attachment`.

### Lossless Remux Tool

- **`POST /api/remux`** — Accepts raw binary file bytes (`Content-Type: application/octet-stream`) with header `x-filename: <encodeURIComponent(filename)>`.
  - Allowed extensions: `.mp4`, `.m4v`, `.mov`, `.webm`, `.mkv`, `.mp3`, `.m4a`, `.ogg`, `.opus`, `.wav`.
  - Runs `ffprobe` before and after `ffmpeg -c copy -movflags +faststart` (for MP4/MOV/M4V) without re-encoding.
  - **Response `200 OK`:** Binary remuxed file with:
    - `Content-Disposition: attachment; filename*=UTF-8''<name (remux).ext>`
    - `X-Probe-Before`: URI-encoded JSON `ProbeSummary`
    - `X-Probe-After`: URI-encoded JSON `ProbeSummary`
  - **Errors:** `400` (`error.api.invalid_body`) for unsupported extensions; `422` / `500` (`error.api.fetch.critical`) if `ffprobe`/`ffmpeg` fails.

---

## Error Codes

Defined in `ERROR_CODES` (`packages/shared/src/download.ts`):

| Code | Meaning |
|---|---|
| `error.api.invalid_body` | Malformed JSON, wrong header, or invalid field value |
| `error.api.link.invalid` | Missing or non-`http(s)` URL |
| `error.api.link.unsupported` | Site not supported or URL has no extractable media |
| `error.api.fetch.fail` | Upstream fetch failed or blocked |
| `error.api.fetch.critical` | Local `yt-dlp` / `ffmpeg` execution failure |
| `error.api.fetch.empty` | No downloadable media found at URL |
| `error.api.fetch.rate` | Upstream rate limit hit |
| `error.api.fetch.short_link` | Short URL failed to expand |
| `error.api.content.too_long` | Media exceeds configured duration limit |
| `error.api.content.video.unavailable` | Video removed or unavailable |
| `error.api.content.video.live` | Live streams cannot be downloaded while live |
| `error.api.content.video.private` | Video is private |
| `error.api.content.video.age` | Age-restricted video (configure `cookiesFromBrowser`) |
| `error.api.content.video.region` | Region-blocked video |
| `error.api.content.post.unavailable` | Post removed or unavailable |
| `error.api.auth.key.missing` / `invalid` | Missing or wrong `Api-Key` header |
| `error.api.auth.jwt.missing` / `not_configured` | Session token auth error |
| `error.api.timed_out` / `unreachable` | Request timed out or API offline |
