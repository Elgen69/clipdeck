import type { MediaItem } from "./media.js";

export type StorageProviderKind = "local" | "s3";
export type CatalogProviderKind = "sqlite" | "postgres" | "supabase" | "custom";
export type VectorProviderKind = "none" | "pgvector" | "qdrant" | "chroma" | "lancedb" | "custom";

export interface StorageConfig {
  storageProvider: StorageProviderKind;
  localMediaDir: string;
  catalogProvider: CatalogProviderKind;
  catalogConnectionString?: string;
  vectorProvider: VectorProviderKind;
  vectorUrl?: string;
  vectorCollection?: string;
}

export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Abstraction for where raw media bytes live (local folder, S3, R2, etc.).
 */
export interface StorageProvider {
  readonly kind: StorageProviderKind;
  putFromLocalFile(localPath: string, key: string): Promise<{ storageKey: string; sizeBytes: number }>;
  openReadStream(storageKey: string, range?: ByteRange): Promise<AsyncIterable<Uint8Array>>;
  stat(storageKey: string): Promise<{ sizeBytes: number; mimeType: string } | null>;
  delete(storageKey: string): Promise<void>;
  /** Absolute path when bytes live on local disk (enables zero-copy Range streaming), else null. */
  localPath(storageKey: string): string | null;
}

export interface MediaSearchFilter {
  query?: string;
  platform?: string;
  tags?: string[];
  limit?: number;
  offset?: number;
}

/**
 * Structured catalog DB (SQLite default, or user-supplied Postgres / Supabase / custom DB).
 */
export interface CatalogRepository {
  readonly kind: CatalogProviderKind;
  upsertMedia(item: MediaItem): Promise<MediaItem>;
  getMediaById(id: string): Promise<MediaItem | null>;
  listMedia(filter?: MediaSearchFilter): Promise<MediaItem[]>;
  updateResumePosition(id: string, resumeSec: number): Promise<void>;
  updateTagsAndNotes(id: string, tags: string[], notes: string | null): Promise<MediaItem | null>;
  deleteMedia(id: string): Promise<void>;
}

export interface VectorChunk {
  chunkId: string;
  mediaId: string;
  text: string;
  startSec?: number;
  endSec?: number;
  metadata: Record<string, string | number | boolean | null>;
}

export interface VectorSearchHit {
  chunkId: string;
  mediaId: string;
  score: number;
  text: string;
  startSec?: number;
  endSec?: number;
}

/**
 * Optional semantic / RAG vector index for searching across titles, notes, and transcripts.
 */
export interface VectorIndexProvider {
  readonly kind: VectorProviderKind;
  isEnabled(): boolean;
  upsertChunks(chunks: VectorChunk[]): Promise<void>;
  search(query: string, topK?: number): Promise<VectorSearchHit[]>;
  deleteByMediaId(mediaId: string): Promise<void>;
}
