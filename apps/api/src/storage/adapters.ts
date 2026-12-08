import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ByteRange,
  CatalogRepository,
  MediaItem,
  MediaSearchFilter,
  StorageProvider,
  VectorIndexProvider,
} from "@vpd/shared";
import { config } from "../config.js";
import { mimeFor } from "../http.js";

export interface StorageBundle {
  storage: StorageProvider;
  catalog: CatalogRepository;
  vector: VectorIndexProvider;
}

// ---------- blob storage: local folder ----------

export function createLocalStorage(root: string): StorageProvider {
  const resolve = (key: string) => {
    const full = path.resolve(root, key);
    if (path.relative(root, full).startsWith("..")) throw new Error("storage key escapes media dir");
    return full;
  };
  return {
    kind: "local",
    async putFromLocalFile(localPath, key) {
      const dest = resolve(key);
      if (path.resolve(localPath) !== dest) fs.renameSync(localPath, dest);
      return { storageKey: key, sizeBytes: fs.statSync(dest).size };
    },
    async openReadStream(key, range?: ByteRange) {
      return fs.createReadStream(resolve(key), range ? { start: range.start, end: range.end } : {});
    },
    async stat(key) {
      try {
        const s = fs.statSync(resolve(key));
        return { sizeBytes: s.size, mimeType: mimeFor(key) };
      } catch {
        return null;
      }
    },
    async delete(key) {
      fs.rmSync(resolve(key), { force: true });
    },
    localPath: (key) => resolve(key),
  };
}

// ---------- catalog: SQLite (node:sqlite, zero dependencies) ----------

const COLUMNS = [
  "id",
  "sourceUrl",
  "platform",
  "extractorId",
  "title",
  "uploader",
  "description",
  "tags",
  "notes",
  "filename",
  "storageKey",
  "mimeType",
  "sizeBytes",
  "durationSec",
  "width",
  "height",
  "videoCodec",
  "audioCodec",
  "wasRemuxed",
  "subtitleKeys",
  "resumeSec",
  "vectorIndexedAt",
  "createdAt",
  "updatedAt",
] as const;

type Row = Record<(typeof COLUMNS)[number], string | number | null>;

function toRow(m: MediaItem): Row {
  return {
    ...m,
    tags: JSON.stringify(m.tags),
    subtitleKeys: JSON.stringify(m.subtitleKeys),
    wasRemuxed: m.wasRemuxed ? 1 : 0,
  } as unknown as Row;
}

function fromRow(r: Record<string, unknown>): MediaItem {
  return {
    ...(r as unknown as MediaItem),
    tags: JSON.parse(String(r.tags ?? "[]")),
    subtitleKeys: JSON.parse(String(r.subtitleKeys ?? "[]")),
    wasRemuxed: Boolean(r.wasRemuxed),
  };
}

export function createSqliteCatalog(file: string): CatalogRepository & { findByStorageKey(key: string): MediaItem | null; countMedia(query?: string): number } {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY, sourceUrl TEXT, platform TEXT NOT NULL, extractorId TEXT,
      title TEXT NOT NULL, uploader TEXT, description TEXT, tags TEXT NOT NULL DEFAULT '[]', notes TEXT,
      filename TEXT NOT NULL, storageKey TEXT NOT NULL UNIQUE, mimeType TEXT NOT NULL, sizeBytes INTEGER NOT NULL,
      durationSec REAL, width INTEGER, height INTEGER, videoCodec TEXT, audioCodec TEXT,
      wasRemuxed INTEGER NOT NULL DEFAULT 0, subtitleKeys TEXT NOT NULL DEFAULT '[]', resumeSec REAL NOT NULL DEFAULT 0,
      vectorIndexedAt TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS media_created ON media(createdAt DESC);
  `);

  const upsert = db.prepare(
    `INSERT INTO media (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map((c) => `:${c}`).join(", ")})
     ON CONFLICT(storageKey) DO UPDATE SET ${COLUMNS.filter((c) => c !== "id" && c !== "createdAt" && c !== "resumeSec")
       .map((c) => `${c} = excluded.${c}`)
       .join(", ")}`,
  );
  const byId = db.prepare("SELECT * FROM media WHERE id = ?");
  const byKey = db.prepare("SELECT * FROM media WHERE storageKey = ?");

  return {
    kind: "sqlite",
    async upsertMedia(item) {
      upsert.run(toRow(item) as any);
      return fromRow(byKey.get(item.storageKey) as Record<string, unknown>);
    },
    async getMediaById(id) {
      const r = byId.get(id);
      return r ? fromRow(r as Record<string, unknown>) : null;
    },
    findByStorageKey(key) {
      const r = byKey.get(key);
      return r ? fromRow(r as Record<string, unknown>) : null;
    },
    countMedia(query?: string) {
      if (query) {
        const q = `%${query}%`;
        const row = db
          .prepare("SELECT COUNT(*) as c FROM media WHERE title LIKE ? OR uploader LIKE ? OR platform LIKE ? OR filename LIKE ? OR notes LIKE ? OR tags LIKE ?")
          .get(q, q, q, q, q, q) as { c?: number } | undefined;
        return Number(row?.c ?? 0);
      }
      const row = db.prepare("SELECT COUNT(*) as c FROM media").get() as { c?: number } | undefined;
      return Number(row?.c ?? 0);
    },
    async listMedia(filter: MediaSearchFilter = {}) {
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (filter.query) {
        where.push("(title LIKE ? OR uploader LIKE ? OR platform LIKE ? OR filename LIKE ? OR notes LIKE ? OR tags LIKE ?)");
        const q = `%${filter.query}%`;
        params.push(q, q, q, q, q, q);
      }
      if (filter.platform) {
        where.push("platform = ?");
        params.push(filter.platform);
      }
      const sql = `SELECT * FROM media ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY createdAt DESC LIMIT ? OFFSET ?`;
      params.push(filter.limit ?? 500, filter.offset ?? 0);
      return db.prepare(sql).all(...params).map((r) => fromRow(r as Record<string, unknown>));
    },
    async updateResumePosition(id, resumeSec) {
      db.prepare("UPDATE media SET resumeSec = ?, updatedAt = ? WHERE id = ?").run(resumeSec, new Date().toISOString(), id);
    },
    async updateTagsAndNotes(id, tags, notes) {
      db.prepare("UPDATE media SET tags = ?, notes = ?, updatedAt = ? WHERE id = ?").run(
        JSON.stringify(tags),
        notes,
        new Date().toISOString(),
        id,
      );
      return this.getMediaById(id);
    },
    async deleteMedia(id) {
      db.prepare("DELETE FROM media WHERE id = ?").run(id);
    },
  };
}

// ---------- vector index: disabled until a provider is plugged in ----------

export function createNoopVectorProvider(): VectorIndexProvider {
  return {
    kind: "none",
    isEnabled: () => false,
    async upsertChunks() {},
    async search() {
      return [];
    },
    async deleteByMediaId() {},
  };
}

function createBundle() {
  if (config.storageProvider !== "local") {
    console.warn(`[storage] STORAGE_PROVIDER=${config.storageProvider} is not implemented yet; using local.`);
  }
  if (config.catalogProvider !== "sqlite") {
    console.warn(`[catalog] CATALOG_DB_PROVIDER=${config.catalogProvider} is not implemented yet; using sqlite.`);
  }
  if (config.vectorProvider !== "none") {
    console.warn(`[vector] VECTOR_DB_PROVIDER=${config.vectorProvider} is not implemented yet; vector indexing is off.`);
  }
  return {
    storage: createLocalStorage(config.mediaDir),
    catalog: createSqliteCatalog(config.catalogPath),
    vector: createNoopVectorProvider(),
  };
}

export const stores = createBundle();
