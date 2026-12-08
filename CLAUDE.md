# CLAUDE.md — ClipDeck

Claude Code loads this file automatically. It follows the rules in [`AGENTS.md`](AGENTS.md); if the two ever disagree, AGENTS.md wins.

## Quick Summary
1. **No comments in source (99%).** Reasoning goes in `docs/module-notes.md` or `docs/decisions.md`. `pnpm standards:strip` removes comments, `pnpm standards:check` enforces it.
2. **Fix root causes now**; when a mistake repeats, add a check to `scripts/standards/check.mjs` instead of a prose rule. Full law: [`docs/principal-engineer-rules.md`](docs/principal-engineer-rules.md).
3. **Manage context:** start from `docs/feature-map.md` and `docs/module-notes.md`, and open only the files and docs the task needs.
4. **Scaffold, don't hand-write:** `pnpm scaffold:feature --name <kebab>` for a new page and route.
5. Shared types, Zod schemas and adapter interfaces go in `packages/shared`. `yt-dlp` / `ffmpeg` / `ffprobe`, SSE and `Range` streaming stay in `apps/api`.
6. Bring-your-own DB / storage / vector DB through the adapters in [`docs/storage-and-vectordb.md`](docs/storage-and-vectordb.md) (default: local disk + SQLite).
7. `pnpm verify` passes before work is done. Never commit `.env*`, cookies or downloaded media.

@AGENTS.md
