import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MediaItem } from "@vpd/shared";
import { config } from "../config.js";
import { mimeFor } from "../http.js";
import { ffprobe, type ProbeInfo } from "../media/ffmpeg.js";
import { stores } from "./adapters.js";

export const MEDIA_EXTS = new Set([".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".flv", ".gif", ".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac", ".aac"]);

export interface RegisterMeta {
  sourceUrl?: string | null;
  platform?: string;
  extractorId?: string | null;
  title?: string;
  tags?: string[];
  notes?: string | null;
  wasRemuxed?: boolean;
  probe?: ProbeInfo | null;
}

/** Adds (or refreshes) a file inside the media dir in the catalog. */
export async function registerFile(fullPath: string, meta: RegisterMeta = {}): Promise<MediaItem> {
  const storageKey = path.relative(config.mediaDir, fullPath).split(path.sep).join("/");
  const existing = stores.catalog.findByStorageKey(storageKey);
  const info = meta.probe ?? (await ffprobe(fullPath));
  const now = new Date().toISOString();
  const filename = path.basename(fullPath);
  const item: MediaItem = {
    id: existing?.id ?? crypto.randomUUID(),
    sourceUrl: meta.sourceUrl ?? existing?.sourceUrl ?? null,
    platform: meta.platform ?? existing?.platform ?? "local",
    extractorId: meta.extractorId ?? existing?.extractorId ?? null,
    title: meta.title ?? existing?.title ?? filename.replace(/\.[^.]+$/, ""),
    uploader: existing?.uploader ?? null,
    description: existing?.description ?? null,
    tags: meta.tags ?? existing?.tags ?? [],
    notes: meta.notes !== undefined ? meta.notes : existing?.notes ?? null,
    filename,
    storageKey,
    mimeType: mimeFor(filename),
    sizeBytes: fs.statSync(fullPath).size,
    durationSec: info?.durationSec ?? null,
    width: info?.width ?? null,
    height: info?.height ?? null,
    videoCodec: info?.videoCodec ?? null,
    audioCodec: info?.audioCodec ?? null,
    wasRemuxed: meta.wasRemuxed ?? existing?.wasRemuxed ?? false,
    subtitleKeys: existing?.subtitleKeys ?? [],
    resumeSec: existing?.resumeSec ?? 0,
    vectorIndexedAt: existing?.vectorIndexedAt ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  return stores.catalog.upsertMedia(item);
}

/** Picks up files dropped into the media dir by hand and forgets catalog rows whose file is gone. */
export async function syncMediaDir() {
  const known = new Set<string>();
  for (const name of fs.readdirSync(config.mediaDir)) {
    const full = path.join(config.mediaDir, name);
    if (!MEDIA_EXTS.has(path.extname(name).toLowerCase()) || name.includes(".vpdtmp") || name.endsWith(".part")) continue;
    if (!fs.statSync(full).isFile()) continue;
    known.add(name);
    if (!stores.catalog.findByStorageKey(name)) {
      try {
        await registerFile(full);
      } catch (err) {
        console.warn(`[library] could not register ${name}:`, err);
      }
    }
  }
  for (const item of await stores.catalog.listMedia({ limit: 100_000 })) {
    if (!fs.existsSync(path.join(config.mediaDir, item.storageKey))) await stores.catalog.deleteMedia(item.id);
  }
}
