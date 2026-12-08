# `@vpd/web` — Frontend App

TypeScript UI organized by feature:
- **`src/features/downloader/`** — URL input, `Auto` / `Audio` / `Mute` pills, multi-item picker, live SSE download queue.
- **`src/features/player/`** — Custom keyboard-first player (`A`/`D` ±0.1x, `←`/`→` configurable skip, `↑`/`↓` volume, zoom/pan, draggable VSC pill, PiP).
- **`src/features/remux/`** — Drag-and-drop lossless container fixer (`Remux` tool).
- **`src/features/library/`** — Media library powered by `CatalogRepository` + optional semantic/RAG search (`VectorIndexProvider`).
- **`src/features/settings/`** — Tabbed settings (Video, Audio, Metadata, Local Processing, Storage & DB, Appearance).

See [`../../docs/downloader-features.md`](../../docs/downloader-features.md) and [`../../docs/player-spec.md`](../../docs/player-spec.md).
