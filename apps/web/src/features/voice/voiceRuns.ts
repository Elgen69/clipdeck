import type { VoiceMatchResponse, VoiceStandIn } from "@vpd/shared";

/**
 * Saved voice-detective runs, per library item, in localStorage. Closing the modal (on purpose or not) never
 * loses a run: results are written the moment they arrive, even if the modal is already closed.
 * Audio from "say same words" is not stored (blobs); re-speaking is one click.
 */
export interface SavedVoiceRun {
  id: string;
  at: string;
  startSec: number;
  durationSec: number;
  result: VoiceMatchResponse | null;
  transcript: string;
  error: string | null;
  standIns: Record<string, VoiceStandIn>;
}

const KEY = "vpd_voice_runs_v1";
const PER_MEDIA = 10;
const MAX_MEDIA = 60;

type Store = Record<string, SavedVoiceRun[]>;

function read(): Store {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Store;
  } catch {
    return {};
  }
}

function write(store: Store) {
  const ids = Object.keys(store);
  if (ids.length > MAX_MEDIA) {
    // drop the media whose newest run is oldest
    ids.sort((a, b) => (store[a][0]?.at ?? "").localeCompare(store[b][0]?.at ?? ""));
    for (const id of ids.slice(0, ids.length - MAX_MEDIA)) delete store[id];
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* quota: keep going without persistence */
  }
}

export const listRuns = (mediaId: string): SavedVoiceRun[] => read()[mediaId] ?? [];

export function saveRun(mediaId: string, run: SavedVoiceRun) {
  const store = read();
  const runs = (store[mediaId] ?? []).filter((r) => r.id !== run.id);
  store[mediaId] = [run, ...runs].slice(0, PER_MEDIA);
  write(store);
}

export function patchRun(mediaId: string, runId: string, patch: Partial<SavedVoiceRun>) {
  const store = read();
  const run = store[mediaId]?.find((r) => r.id === runId);
  if (!run) return;
  Object.assign(run, patch);
  write(store);
}

export function deleteRun(mediaId: string, runId: string) {
  const store = read();
  store[mediaId] = (store[mediaId] ?? []).filter((r) => r.id !== runId);
  if (!store[mediaId].length) delete store[mediaId];
  write(store);
}

// ---------- audition audio (IndexedDB: blobs are too big for localStorage) ----------

const DB = "vpd_voice";
const STORE = "auditions";

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = fn(d.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** key: `${runId}|${voiceId}` */
export const saveAudition = (runId: string, voiceId: string, blob: Blob) =>
  tx("readwrite", (s) => s.put(blob, `${runId}|${voiceId}`)).catch(() => undefined);

export async function loadAuditions(runId: string): Promise<Record<string, Blob>> {
  try {
    const range = IDBKeyRange.bound(`${runId}|`, `${runId}|￿`);
    const keys = (await tx("readonly", (s) => s.getAllKeys(range))) as string[];
    const blobs = (await tx("readonly", (s) => s.getAll(range))) as Blob[];
    return Object.fromEntries(keys.map((k, i) => [k.split("|")[1], blobs[i]]));
  } catch {
    return {};
  }
}

export const deleteAuditions = (runId: string) =>
  tx("readwrite", (s) => s.delete(IDBKeyRange.bound(`${runId}|`, `${runId}|￿`))).catch(() => undefined);
