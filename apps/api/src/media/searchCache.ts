import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

const cacheDir = path.join(config.dataDir, "cache");
fs.mkdirSync(cacheDir, { recursive: true });

export interface CacheEntry<V> {
  at: number;
  value: V;
}

const dirty = new Set<DiskCache<unknown>>();
process.on("exit", () => dirty.forEach((c) => c.flush()));

export class DiskCache<V> {
  private readonly map = new Map<string, CacheEntry<V>>();
  private readonly file: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(name: string, private readonly maxEntries: number) {
    this.file = path.join(cacheDir, `${name}.json`);
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")) as [string, CacheEntry<V>][];
      for (const [key, entry] of saved) if (entry && typeof entry.at === "number") this.map.set(key, entry);
    } catch {
      this.map.clear();
    }
  }

  entry(key: string): CacheEntry<V> | undefined {
    return this.map.get(key);
  }

  fresh(key: string, maxAgeMs: number): V | undefined {
    const e = this.map.get(key);
    return e && Date.now() - e.at < maxAgeMs ? e.value : undefined;
  }

  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, { at: Date.now(), value });
    while (this.map.size > this.maxEntries) this.map.delete(this.map.keys().next().value!);
    dirty.add(this as DiskCache<unknown>);
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), 2_000);
    this.timer.unref();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    dirty.delete(this as DiskCache<unknown>);
    const tmp = `${this.file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify([...this.map]));
      fs.renameSync(tmp, this.file);
    } catch (err) {
      console.warn(`[cache] could not save ${path.basename(this.file)}:`, err);
    }
  }
}

export class CoolingDown extends Error {
  constructor(readonly gate: string, readonly retryAfterMs: number) {
    super(`${gate} is cooling down`);
  }
}

const MAX_COOLDOWN_MS = 30 * 60_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class RateGate {
  private chain: Promise<void> = Promise.resolve();
  private lastStart = 0;
  private until = 0;
  private strikes = 0;
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    readonly name: string,
    private readonly opts: { gapMs: number; cooldownMs: number; concurrency: number },
  ) {}

  coolingDownMs(): number {
    return Math.max(0, this.until - Date.now());
  }

  limited(retryAfterSec?: number): CoolingDown {
    this.strikes++;
    const backoff = Math.min(this.opts.cooldownMs * 2 ** (this.strikes - 1), MAX_COOLDOWN_MS);
    this.until = Math.max(this.until, Date.now() + Math.max(backoff, (retryAfterSec ?? 0) * 1000));
    return new CoolingDown(this.name, this.coolingDownMs());
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.coolingDownMs() > 0) throw new CoolingDown(this.name, this.coolingDownMs());
    if (this.running >= this.opts.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      const turn = this.chain.then(async () => {
        const wait = this.lastStart + this.opts.gapMs - Date.now();
        if (wait > 0) await sleep(wait);
        this.lastStart = Date.now();
      });
      this.chain = turn;
      await turn;
      if (this.coolingDownMs() > 0) throw new CoolingDown(this.name, this.coolingDownMs());
      const out = await fn();
      this.strikes = 0;
      return out;
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}

export function shared<K, T>(inflight: Map<K, Promise<T>>, key: K, start: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = start().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export const retryAfterHeader = (res: Response): number | undefined => {
  const raw = res.headers.get("retry-after");
  const sec = raw ? Number(raw) : NaN;
  return Number.isFinite(sec) && sec > 0 ? sec : undefined;
};
