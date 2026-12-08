# Deploying a public instance

1. A VPS with Docker, and two DNS names pointing at it (e.g. `app.example.com`, `api.example.com`).
2. `cp .env.example .env`, then set `WEB_DOMAIN`, `API_DOMAIN` and `TUNNEL_SECRET` (`openssl rand -hex 32`).
3. `docker compose up -d --build`. Caddy gets HTTPS certificates automatically.

What runs:
- **web** (Caddy): the static app, including the in-browser AI models (`/models/*.onnx`, built during the image build by `scripts/build-web-model.py`).
- **api** (Node + yt-dlp + ffmpeg): runs with `APP_MODE=public`.

## What `APP_MODE=public` changes

| | local (default) | public |
|---|---|---|
| processing queue | everyone sees everything | each visitor sees only their own jobs (random per-browser id; IP for plain cobalt clients) |
| library, player library, `/api/media*` | on | **off (404)**; downloads are handed to the visitor and deleted when the tunnel expires (`TUNNEL_LIFESPAN`, 1 h) |
| links to localhost / private networks | allowed | refused (`error.api.link.invalid`); yt-dlp's generic extractor off |
| `cookiesFromBrowser` | honoured | ignored |
| rate limit on `POST /` | off | 20 / min / IP with `RateLimit-*` headers, 429 `error.api.rate_exceeded`; 3 active jobs per visitor |
| server remux uploads | 8 GB | 256 MB |
| low disk | ignored | refuses new jobs under 2 GB free (`error.api.capacity`) |
| upscaling | server GPU (`/api/media/:id/enhance`) **and** in-browser | **in-browser only**: runs on the visitor's GPU (WebGPU); nothing uploaded, no server cost |

Every limit is an env var (see `.env.example`). `pnpm smoke` boots a public instance and checks each of these.

## Known limits
- **YouTube and datacenter IPs:** YouTube often blocks or throttles VPS addresses. Most other sites work; for YouTube, consider an
  outbound proxy (`HTTP_PROXY` for yt-dlp) or run the instance from a residential connection.
- **Keep yt-dlp fresh:** rebuild the image (or `pip install -U yt-dlp` in the container) when sites break.
- **Legal:** a public downloader can receive takedown requests. The About page carries the terms of use; keep them.
- The Docker files are written but haven't been build-tested in CI yet. Run `docker compose build` once before relying on them.
