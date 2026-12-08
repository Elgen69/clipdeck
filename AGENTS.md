# AGENTS.md — ClipDeck

Rules for any engineer or AI coding agent working in this repository. The engineering law is [`docs/principal-engineer-rules.md`](docs/principal-engineer-rules.md); this file is the short version plus what only judgment can cover.

## 0. Always first
1. **No comments in source (99%).** Nothing in `apps/*/src`, `packages/*/src` or `scripts/`: no narrative, TODOs, ticket ids, banners or commented-out code, and zero in CSS. Only tool directives and one-line `/** */` contracts on exported `packages/shared` symbols may stay. Reasoning goes in [`docs/module-notes.md`](docs/module-notes.md) or [`docs/decisions.md`](docs/decisions.md).
2. **Fix the root cause now.** No "for now" workarounds, `any`, duplicated literals, dead files or fake data. Clean up existing occurrences in the same change.
3. **Prefer a check to a rule.** When something goes wrong, make it impossible through types or folder layout, or catch it in [`scripts/standards/check.mjs`](scripts/standards/check.mjs), before writing prose about it.
4. **`pnpm verify` passes before work is called done** (standards → typecheck → smoke → web build).
5. **Never commit** `.env*`, cookies, or downloaded media (`*.mp4`, `*.mkv`, …).

## 1. Managing context
- **Read only what the task needs.** Start from [`docs/feature-map.md`](docs/feature-map.md) for UI names and file locations and [`docs/module-notes.md`](docs/module-notes.md) for a file's invariants, then open just those files. Load the large docs (`architecture.md`, `player-spec.md`, `storage-and-vectordb.md`, `downloader-features.md`, `decisions.md`) only when the task touches that area.
- **The code is the context.** Whatever is in source gets copied by the next agent, so leave it in the state you want copied.
- **Docs live in `docs/`, never in `src/`.** Session notes go in `docs/SESSION-NOTES-<date>-<agent>.md`, decisions in `docs/decisions.md`, per-file invariants in `docs/module-notes.md`. When you change a file listed in module-notes, update its row in the same change.
- **Use the scripts, don't re-derive them.** `pnpm scaffold:feature --name <kebab>` (new page and route), `pnpm standards:check`, `pnpm standards:strip`, `pnpm tools:check`, `pnpm tools:update`, `pnpm smoke`.
- **Other sessions may be editing this tree.** Re-read a file before editing it, and never write back a stale copy.

## 2. Repo & tech stack
- **Package manager:** `pnpm` workspaces (`apps/web`, `apps/api`, `packages/shared`). Strict **TypeScript** everywhere.
- **Shared contracts first:** request/response types, settings schemas, catalog records and storage/catalog/vector adapter interfaces live in `packages/shared`, which stays framework-free. `apps/web` never imports `apps/api`, and `apps/api` never imports UI code.
- **Heavy work stays in `apps/api`:** `yt-dlp` / `ffmpeg` / `ffprobe`, SSE progress, remuxing and HTTP `206` range streaming. Never in serverless or edge routes.
- **Auto-remux fragmented downloads:** MP4/MOV/M4V with fragmented brands (`iso5`, `iso6`, `dash`) or missing `nb_frames` are remuxed losslessly (`ffmpeg -c copy -movflags +faststart`) before the job is ready.
- **Pluggable storage & DB:** never hardcode a folder path or database vendor in UI/route logic; go through the adapter interfaces.
- **Feature slices:** one folder per feature in `apps/web/src/features/<name>/`. Don't add new imports between sibling features; shared pieces move to `apps/web/src/components` or `apps/web/src/lib`. Icons live in `apps/web/src/components/icons.tsx`.
- **The API contract** is `packages/shared/src/download.ts`; app-specific endpoints go under `/api/*` or as optional request keys.

## 3. Deterministic checks first (save AI quota)
- New endpoint or behaviour → add a check to `scripts/smoke.mjs` in the same change. New tool dependency → add it to `scripts/doctor.mjs`.
- Download breaks on a site → run `pnpm tools:update` before touching code.
- A pre-commit hook (`pnpm hooks:install`) runs the standards check on staged files.
- UI changes: check the screen in a real browser at about 360 px and 1280 px wide, with no console errors.

## 4. UI rules from the owner
- **Dialogs, modals and panels never close on a click outside them.** Only their close button (or Esc) closes them, and a dialog with work in flight asks before closing.
- Anything a user ran (results, generated audio) is saved and restored when they reopen it. Closing must never lose work.

## 5. Working prototype preservation
- Do not delete or break `player.html`, `server.py`, or `Launch Player & Downloader.bat` until `apps/web` + `apps/api` fully replace them and pass end-to-end checks.
