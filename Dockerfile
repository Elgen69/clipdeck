# Public deployment image(s). See docs/deploy.md.
#   docker compose up -d --build     (uses docker-compose.yml + deploy/Caddyfile)

# ---------- shared base: node + pnpm ----------
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /app

# ---------- install workspace deps ----------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

# ---------- build the web app + the in-browser AI models ----------
FROM deps AS web-build
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
 && pip3 install --no-cache-dir --break-system-packages numpy onnx && rm -rf /var/lib/apt/lists/*
COPY . .
ARG VITE_API_URL
ENV VITE_API_URL=$VITE_API_URL
RUN python3 scripts/build-web-model.py && pnpm --filter @vpd/web build

# ---------- static web: Caddy (also terminates TLS and proxies the API) ----------
FROM caddy:2-alpine AS web
COPY --from=web-build /app/apps/web/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile

# ---------- API: node + yt-dlp + ffmpeg ----------
FROM base AS api
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates \
 && pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" curl_cffi \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/packages/shared/node_modules ./packages/shared/node_modules
COPY package.json pnpm-workspace.yaml ./
COPY packages/shared packages/shared
COPY apps/api apps/api
ENV APP_MODE=public API_HOST=0.0.0.0 API_PORT=9000 TRUST_PROXY=true LOCAL_MEDIA_DIR=/data/media DATA_DIR=/data/state CATALOG_SQLITE_PATH=/data/state/catalog.db
VOLUME /data
EXPOSE 9000
USER node
WORKDIR /app/apps/api
CMD ["node", "node_modules/tsx/dist/cli.mjs", "src/index.ts"]
