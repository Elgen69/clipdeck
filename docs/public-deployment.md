# Public Deployment & Multi-User Architecture

> **Status (Claude, 2026-12-08):** `APP_MODE=public` is implemented. It covers per-visitor job scoping, SSRF guard, rate limits with `RateLimit-*` headers, the disk guard, ephemeral downloads, server library and upscaler off, and the in-browser WebGPU upscaler. Operator guide: [`deploy.md`](deploy.md). Still open from this design: Turnstile sessions, the browser OPFS library, the outbound proxy pool.

Our app supports two operating modes from the same codebase so it works **both** as a zero-config personal desktop tool **and** as a scalable public web application for the general public.

---

## 1. Operating Modes (`APP_MODE=local | public`)

| Aspect | `local` Mode (Personal / Self-Hosted) | `public` Mode (General Public Web App) |
|---|---|---|
| **Media Storage** | Server `media/` folder + SQLite catalog | **Stateless proxy + Browser-local OPFS / IndexedDB library** (files stay on each user's device; nothing stored permanently on server) |
| **Remux & Polish Export** | Local `ffmpeg` (or browser) | **100% On-Device** (WebGL2 live polish + WebCodecs/libav.js Wasm remux & export — \$0 server CPU/GPU burn) |
| **User Library & Resume** | Local SQLite DB | Browser IndexedDB/OPFS by default, **or** Bring-Your-Own DB/Storage (user connects their own Supabase/Postgres, S3/R2, or Vector DB) |
| **Server Media Endpoints** | `/api/media/*` enabled | `/api/media/*` disabled unless authenticated per-user / BYO storage; `/tunnel` streams ephemerally and cleans up immediately |
| **Auth & Bot Protection** | None required | Cloudflare Turnstile (`POST /session` JWT) + per-IP rate limiting + optional `Api-Key` |

---

## 2. Public Security & Abuse Hardening Checklist

Before exposing `apps/api` to the public internet:
1. **SSRF Protection on `POST /`:** Reject private/loopback/link-local IP ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`) after DNS resolution before passing any URL to `yt-dlp`.
2. **Turnstile / Session Tokens (`POST /session`):** Enable short-lived HMAC/JWT session tokens + `SESSION_RATELIMIT_MAX` so bots can't hammer extraction endpoints.
3. **Hard Limits:** Enforce `DURATION_LIMIT` (e.g. max 3 hours on free public tier), max concurrent `yt-dlp` jobs per IP, max `/api/remux` upload size (or run remux purely in-browser via `libav.js` Wasm in `public` mode).
4. **Disable Server-Side Cookie Reading:** Force `cookiesFromBrowser` to `"none"` when `APP_MODE=public` so public users can never read cookies from the host server.
5. **Ephemeral Cleanup:** In `public` mode, auto-delete temporary download files as soon as the `/tunnel` stream finishes (or after TTL expiry) so disk usage stays bounded.
6. **Outbound Proxy Pool / Egress:** Support configurable outbound proxy (`HTTP_PROXY` / residential/IPv6 rotation) for `yt-dlp` so public traffic doesn't get a single VPS IP rate-limited by YouTube/TikTok/Instagram.

---

## 3. Why On-Device Processing Is Our Superpower at Public Scale

- **Live WebGL2 Polish (`webglPolish.ts`):** Already runs 100% on the user's browser GPU.
- **Browser Remux (`libav.js` Wasm) + Polished Export (`WebCodecs`):** Moves all heavy remuxing, cover-art embedding, and video upscaling onto the user's own hardware — letting a tiny, cheap API server handle extraction/tunneling for thousands of public users simultaneously.
- **Browser OPFS Library:** Chrome, Edge, Firefox, and Safari all support Origin Private File System (OPFS), letting public users keep a private, seekable local library + resume timestamps right inside their browser with zero account required and zero server storage cost!
