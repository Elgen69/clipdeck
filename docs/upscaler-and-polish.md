# Video Upscaler & Polish Architecture (Public-First)

Low-bitrate social media streams (for example, Dailymotion `xc0jn9u` at `360x640` / `461 kbps`) look soft and blocky. Because this app is built for the **general public** (not just one person's local GPU), our upscaling and polish strategy keeps **server GPU cost at \$0 by default** by running enhancement on the **user's own device** first, while still supporting self-hosted / Pro GPU workers.

---

## Tier 1 — Live Real-Time Browser GPU Polish (Shipped — \$0 Server Cost)

- **Files:** `apps/web/src/features/player/webglPolish.ts`, `PlayerPage.tsx`, `player.css`
- **Runs on:** Every visitor's own browser GPU (Windows, macOS, Linux, Android, iOS) at full video framerate via WebGL2 (`requestVideoFrameCallback`).
- **Pipeline:**
  1. Edge-preserving 5-tap luma-weighted bilateral deblock/denoise (cleans low-bitrate macroblocks while keeping edges intact).
  2. **Contrast Adaptive Sharpening (CAS)** — sharpens real detail while clamping flat/noisy regions to prevent ringing.
  3. Subtle micro-contrast + skin-safe vibrance polish, supersampled up to `2x`.
- **Controls:** Bottom bar **`polish`** button or **`E`** (`off` → `subtle` → `crisp` → `vivid`), plus **`split`** / **`B`** for a live 50/50 before/after comparison divider.
- **Future upgrade:** Optional WebGPU Anime4K / FSR-style multi-pass shader for devices supporting `navigator.gpu` (automatic fallback to WebGL2).

---

## Tier 2 — On-Device Polished File Export (Browser WebCodecs + WebGL2 — \$0 Server Cost)

When a public user wants to **download/export** a polished, upscaled `.mp4` without burning server GPUs:

- **How it works (100% client-side in Chrome / Edge / Safari):**
  1. Browser decodes source frames with hardware-accelerated **WebCodecs (`VideoDecoder`)**.
  2. Feeds each frame through our existing **WebGL2 Polish Shader** (`webglPolish.ts`) at `2x` / `1080p`.
  3. Encodes frames using the user's own hardware encoder via **WebCodecs (`VideoEncoder`, H.264)** and copies the original audio track into a clean fast-start MP4 (`mp4-muxer`).
- **Why this wins for public scale:** Scales to unlimited concurrent public users at **\$0 server compute**, zero file upload wait, and full privacy (frames never leave the user's device).

---

## Tier 3 — Server upscaler (`POST /api/media/:id/enhance`) — SHIPPED (Claude, 2026-12-08)

**What shipped** (`apps/api/src/media/enhance.ts`, `packages/shared/src/enhance.ts`, `apps/web/src/features/enhance/`):
- Engines: `fast` (one ffmpeg pass: hqdn3d → libplacebo `ewa_lanczossharp` + deband on GPU via Vulkan, CPU lanczos fallback → `cas=0.3`),
  `ai` (Real-ESRGAN `realesr-animevideov3` x2/x3/x4), `ai-best` (Real-ESRGAN `realesrgan-x4plus`).
- AI pipeline is streamed in 90-frame batches (ffmpeg PNG pipe → realesrgan-ncnn-vulkan → encoder pipe), so disk use stays bounded on long videos; audio is copied back in at the end.
- Targets: `auto` (short side <720 → 1080, 720–1079 → 1440, ≥1080 → "not needed") or 720/1080/1440/2160; `force` overrides. Output = new library item, original untouched.
- Encoder: first that passes a real 1-frame test encode (h264_nvenc → amf → qsv → videotoolbox → libx264 CRF 16). Override with `ENHANCE_ENCODER`.
- Runs in the processing queue on its own one-at-a-time "gpu" lane; cancel kills ffmpeg + realesrgan.
- UI: "upscale" button on library cards and in the player header (highlighted for low-res); "low-res" badge on library cards.
- Install: `pnpm tools:upscaler` (downloads the Real-ESRGAN v0.2.5.0 release + proves Vulkan with one frame). Smoke tests cover both engines.
- Measured on the RTX 4050 laptop at 360p: `ai` ≈ 13 fps, `ai-best` ≈ 0.6 fps.
- Gotcha: ffmpeg 9.0's NVENC needs NVIDIA driver ≥ 610; on driver 573 it fails, so the encoder test picks AMF (the AMD iGPU) instead.

### Original proposal (Gemini)

For users running the app **self-hosted on their own machine** (or an optional paid GPU worker tier on a hosted deployment):

- **Auto-detected FFmpeg hardware encoder priority:**
  1. `h264_nvenc` (NVIDIA GPUs)
  2. `h264_amf` (AMD GPUs)
  3. `h264_qsv` (Intel Quick Sync)
  4. `h264_videotoolbox` (Apple Silicon / macOS)
  5. `libx264` (portable CPU fallback)
- **Fast FFmpeg Polish Filter Chain (zero extra binaries):**
  - `polish-2x`: `hqdn3d=1.8:1.4:4:3,deband=1thr=0.02:2thr=0.02:3thr=0.02,scale=iw*2:ih*2:flags=lanczos,cas=strength=0.65,eq=contrast=1.04:saturation=1.06`
  - `polish-1080`: same denoise/deband/CAS chain scaled proportionally to 1080p long edge (even dimensions), `-c:a copy`, `-movflags +faststart`.
- **Optional Neural AI Super-Resolution (`realesrgan-ncnn-vulkan`):**
  - Pluggable local Vulkan binary auto-detected by `scripts/doctor.mjs` (disabled by default on public instances unless `ENABLE_SERVER_ENHANCE=true`).

### Proposed API Contract (Gated by `ENABLE_SERVER_ENHANCE`)
- (as built: `GET /api/enhance/capabilities` → `EnhanceCapabilities` `{ enabled, engines[], encoder, gpuScaling }`)
- `GET /api/enhance/capabilities` → `{ serverEnabled: boolean, encoders: string[], presets: string[], realesrgan: boolean }`
- `POST /api/media/:id/enhance` `{ preset: "polish-2x" | "polish-1080" | "ai-2x", saveAsCopy?: boolean }` → returns `403` when `ENABLE_SERVER_ENHANCE=false` (so public web falls back cleanly to Tier 1/Tier 2 on-device processing).
