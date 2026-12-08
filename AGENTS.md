# AGENTS.md — ClipDeck

Rules for any engineer or AI coding agent working in this repository.

## 1. Read First
Before writing code, read:
- [`docs/architecture.md`](docs/architecture.md)
- [`docs/decisions.md`](docs/decisions.md)
- [`docs/downloader-features.md`](docs/downloader-features.md)
- [`docs/player-spec.md`](docs/player-spec.md)
- [`docs/storage-and-vectordb.md`](docs/storage-and-vectordb.md)

## 2. Repo & Tech Stack Conventions
- **Package manager:** `pnpm` workspaces (`apps/web`, `apps/api`, `packages/shared`).
- **Language:** Strict **TypeScript** across frontend, backend, and shared contracts.
- **Shared contracts first:** Request/response types, download settings schemas, media catalog records, and vector/storage adapter interfaces belong in `packages/shared` so `apps/web` and `apps/api` never drift.
- **Never run heavy `yt-dlp` / `ffmpeg` jobs inside serverless edge routes:** Keep all media extraction, SSE progress streaming, remuxing, and HTTP `206` range streaming in `apps/api`.
- **Auto-remux fragmented downloads:** Any downloaded MP4/MOV/M4V with fragmented brands (`iso5`, `iso6`, `dash`) or missing `nb_frames` must be losslessly remuxed (`ffmpeg -c copy -movflags +faststart`) before marking the job ready.
- **Pluggable storage & DB:** Never hardcode a single folder path or database vendor inside UI/route logic. Go through the storage/catalog/vector adapter interfaces defined in `packages/shared`.
- **Keep docs in `docs/`:** Document architectural decisions in `docs/decisions.md` rather than cluttering source files with long prose comments.
- **Secrets & media:** Never commit `.env`, `.env.local`, cookies, or downloaded media files (`*.mp4`, `*.mkv`, etc.).

## 3. Deterministic Checks First (save AI quota)
- Verify with scripts, not by hand: `pnpm verify` (typecheck + offline smoke + web build) must pass before a change is called done.
- New endpoint or behaviour → add a check to `scripts/smoke.mjs` in the same change. New tool dependency → add it to `scripts/doctor.mjs` (`pnpm tools:check`).
- Download breaks on a site → run `pnpm tools:update` before touching code.
- Keep `apps/api` speaking the shared JSON contract (`packages/shared/src/download.ts`); app-specific endpoints go under `/api/*` or as optional request keys.

## 4. UI Rules From The Owner
- **Dialogs, modals and panels never close on a click outside them.** Only their close button (or Esc) closes them, and a dialog with work in flight asks before closing.
- Anything a user ran (results, generated audio) is saved and restored when they reopen it. Closing must never lose work.

## 5. Working Prototype Preservation
- Do not delete or break `player.html`, `server.py`, or `Launch Player & Downloader.bat` until `apps/web` + `apps/api` fully replace them and pass end-to-end checks.
