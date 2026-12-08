# `@vpd/api` — Media Worker & Storage API

Node.js + TypeScript service responsible for:
- **`routes/`**: REST + SSE endpoints (`/health`, `/probe`, `/download`, `/remux`, `/jobs/:id/events`, `/videos`, `/stream/:id`, `/settings`, `/search`).
- **`queue/`**: Bounded concurrent `yt-dlp` / `ffmpeg` job queue with cancellation and SSE progress broadcasting.
- **`media/`**: `yt-dlp` command builder (download settings -> flags), `ffprobe` container inspector, lossless `ffmpeg -c copy -movflags +faststart` remuxer.
- **`storage/`**: Implementations of `@vpd/shared` `StorageProvider` (`local`, `s3`), `CatalogRepository` (`sqlite`, `postgres`, `supabase`, `custom`), and `VectorIndexProvider` (`none`, `pgvector`, `qdrant`, `lancedb`, `chroma`).

See [`../../docs/architecture.md`](../../docs/architecture.md) and [`../../docs/storage-and-vectordb.md`](../../docs/storage-and-vectordb.md).
