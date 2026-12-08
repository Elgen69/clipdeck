# Contributing

Thanks for helping. The short version:

1. **Set up:** Node ≥ 22.5, pnpm 9, Python 3 with `pip install -U "yt-dlp[default]" curl_cffi`, and ffmpeg on your PATH.
   Then `pnpm install` and `pnpm tools:check` (it tells you exactly what's missing).
2. **Run:** `pnpm dev` → web on http://127.0.0.1:5173, API on http://127.0.0.1:9000.
3. **Before you open a PR:** `pnpm verify` must pass (typecheck, offline API smoke test, production web build). No network or GPU needed.
4. **Rules** (full list in [`AGENTS.md`](AGENTS.md)):
   - Keep the API speaking cobalt's contract (`packages/shared/src/cobalt.ts`); our extensions live under `/api/*` or as extra optional keys.
   - Shared types go in `packages/shared`; heavy work (yt-dlp, ffmpeg) stays in `apps/api`.
   - New endpoint or behaviour → add a check to `scripts/smoke.mjs` in the same PR.
   - Anything that must stay safe on a public instance goes behind `APP_MODE=public` (see [`docs/public-deployment.md`](docs/public-deployment.md)).
   - Never commit `.env*`, cookies, downloaded media, or binaries under `tools/`.
   - Don't use cobalt's name, logo or artwork.
5. **A site broke?** Run `pnpm tools:update` first; most breakages are fixed by a newer yt-dlp.

By contributing you agree that your contribution is licensed under the MIT license in [`LICENSE`](LICENSE).
