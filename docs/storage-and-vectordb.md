# Pluggable Storage, Catalog DB & Vector/RAG Architecture

## Why This Exists
A plain folder works for 10 videos, but breaks down once users download hundreds of clips across YouTube, TikTok, Instagram, X, and Dailymotion—or want to connect their own database or search videos by topic/transcript later.

At the same time, **nobody should be forced to spin up Postgres or Qdrant just to download a video**. So the system uses three clean, independent TypeScript adapter interfaces in `packages/shared`:

1. **`StorageProvider`** — Where the actual `.mp4` / `.mp3` / `.vtt` / thumbnail bytes live.
2. **`CatalogRepository`** — Structured metadata (title, source URL, platform, duration, resolution, codec, remuxed flag, tags, user notes, resume position).
3. **`VectorIndexProvider`** — Optional embeddings & semantic/RAG search over video metadata, descriptions, tags, and downloaded captions/transcripts.

---

## Supported / Planned Providers

| Layer | Default (Zero-Config) | Pluggable Bring-Your-Own Options |
|---|---|---|
| **Blob Storage** (`StorageProvider`) | `local` (`./media` or any user-configured folder) | `s3` (AWS S3, Cloudflare R2, MinIO, Backblaze B2) |
| **Catalog DB** (`CatalogRepository`) | `sqlite` (`./data/catalog.db`) | `postgres`, `supabase`, `custom` (REST/Webhook) |
| **Vector / RAG DB** (`VectorIndexProvider`) | `none` (disabled until configured) | `pgvector`, `qdrant`, `chroma`, `lancedb`, `pinecone`, `custom` |

---

## How Bring-Your-Own DB & Vector Search Works

1. **Configuring a DB / Folder:**
   - Users can set `.env` variables (`STORAGE_PROVIDER`, `CATALOG_DB_PROVIDER`, `VECTOR_DB_PROVIDER`, connection URL + key) **or** configure them in the **Settings -> Storage & Database** tab.
   - Changing `LOCAL_MEDIA_DIR` immediately points downloads/library at any folder on disk.
   - Connecting `postgres` / `supabase` stores every downloaded item's metadata, tags, source URL, and playback progress in their own database.
2. **Vector / RAG Readiness (Non-Blocking):**
   - Whenever a video is downloaded (with optional subtitles/transcript `.vtt`/`.srt` + description + user notes), an asynchronous post-download hook builds text chunks and calls `VectorIndexProvider.upsert(chunks)` **only if a Vector DB is configured**.
   - If `VECTOR_DB_PROVIDER=none`, downloads finish without any embedding calls or latency.
   - Later, enabling `pgvector` / `qdrant` / `lancedb` unlocks:
     - *"Find that clip where they talked about..."* (semantic search returning exact `mediaId` + timestamp `startSec` -> jump straight into the Player at that timestamp!).
     - Backfill button in Settings (`Index existing library`) to embed previously downloaded videos.

---

## Core Data Model (`MediaItem`)
- `id`: UUID / stable ID
- `sourceUrl`, `platform` (`youtube`, `tiktok`, `instagram`, `dailymotion`, `x`, etc.), `extractorId`
- `title`, `uploader`, `description`, `tags[]`, `notes`
- `storageKey` (relative path or S3 object key), `mimeType`, `sizeBytes`
- `durationSec`, `width`, `height`, `videoCodec`, `audioCodec`, `needsRemux`, `remuxedAt`
- `subtitleKeys[]` (saved `.vtt`/`.srt` tracks)
- `resumeSec`, `createdAt`, `updatedAt`
- `vectorIndexedAt` (nullable timestamp)
