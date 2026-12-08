# Cobalt Tools Parity Specification

All user-facing features and settings modeled after `cobalt.tools`, mapped to our `yt-dlp` + `ffmpeg` backend.

---

## 1. Main Downloader Workspace
- **URL Input Bar:** Paste any public URL (YouTube, Shorts, TikTok, Instagram Reels/Posts/Carousels, X/Twitter, Dailymotion, Facebook, Reddit, Vimeo, SoundCloud, Twitch clips, etc.).
- **Quick Probe (`Inspect`):** Optional pre-fetch showing title, duration, uploader, thumbnail, and available formats/resolutions before downloading.
- **Mode Switcher (3-pill toggle):**
  - `Auto` — Best video + audio combined (respecting quality/codec settings).
  - `Audio` — Audio-only extraction (respecting audio format/bitrate settings).
  - `Mute` — Video stream only, audio stripped (`-an`).
- **Picker Modal (Multi-item posts):** When a URL resolves to a playlist, album, or Instagram/TikTok carousel, let the user download individual items or all items cleanly.
- **Live Queue Panel:** Shows active, remuxing, queued, completed, and failed jobs with real-time `%`, speed, ETA, cancel/retry, and a one-click **Play** button on completion.

---

## 2. Settings Tabs (Cobalt Parity)

### Video
- **Quality Ceiling:** `max (8k+)`, `2160p (4k)`, `1440p`, `1080p`, `720p`, `480p`, `360p`, `240p`, `144p` (falls back to highest available at or below ceiling).
- **Preferred Codec:**
  - `H.264 + AAC` (maximum compatibility, `.mp4`)
  - `AV1 + Opus` (best compression/HDR up to 8K)
  - `VP9 + Opus` (up to 4K HDR)
- **Container / Filename Style:** `classic`, `pretty`, `basic`, `nerdy` (with source ID/codec tags).
- **Subtitles / Captions:** Toggle download + embed/save `.vtt`/`.srt` (also feeds future Vector/RAG indexing!).

### Audio
- **Audio Format:** `best` (original stream), `mp3`, `ogg`, `wav`, `opus`.
- **Audio Bitrate:** `320`, `256`, `128`, `96`, `64`, `8` kb/s.
- **Original / High-Fidelity Audio:** Prefer highest-bitrate source audio track.

### Metadata & Privacy
- **Embed Metadata & Thumbnail:** Toggle `--embed-metadata` / `--embed-thumbnail` vs clean stripped files.
- **Disable Tracking Parameters:** Clean URLs before saving source metadata.

### Local Processing & Advanced
- **Auto-Remux Fragmented MP4s:** `on` (default) — runs `ffprobe` + lossless `ffmpeg -c copy -movflags +faststart`.
- **Browser Cookies / Auth Source:** Optional `--cookies-from-browser` (`none`, `chrome`, `edge`, `firefox`) for age-gated or logged-in quality streams.
- **Concurrency:** Max simultaneous downloads (`1`–`5`).

### Appearance
- **Theme:** Dark / Obsidian (default), System, Light, Accent color picker.
- **Reduced Motion / Minimal Mode.**

---

## 3. Standalone Tools
- **Remux Tool (`Remux` / `meowbalt` equivalent):**
  - Drag and drop any `.mp4`, `.m4v`, `.mov`, `.webm`, `.mkv`, `.mp3`, `.m4a`, `.ogg`, `.opus`, `.wav`.
  - Losslessly re-muxes container headers (`-c copy -movflags +faststart` for MP4/MOV) to fix broken duration, unseekable streams, or timestamp drift.
  - Shows before/after `ffprobe` stats (`major_brand`, `nb_frames`, `duration`, `size`).
