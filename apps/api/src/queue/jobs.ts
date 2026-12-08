import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Job, JobStatus } from "@vpd/shared";
import { config } from "../config.js";
import { convertToGif, ffprobe, remuxFaststart, stripAudio, stripMetadata } from "../media/ffmpeg.js";
import { childEnv } from "../media/proc.js";
import { classifyError, downloadArgs, FILE_PREFIX, PROGRESS_PREFIX } from "../media/ytdlp.js";
import { registerFile } from "../storage/library.js";
import type { Tunnel } from "../tunnels.js";

const TERMINAL: JobStatus[] = ["done", "error", "cancelled"];
/** reads status through a function so TS doesn't keep a stale narrowing across awaits */
const cancelled = (job: Job) => job.status === "cancelled";
const num = (v: string | undefined) => (v === undefined || v === "NA" || v === "None" || v === "" ? null : Number(v));

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else child.kill("SIGTERM");
}

/** Downloads share one lane; GPU-heavy tasks (upscaling) run one at a time in their own lane. */
type Lane = "download" | "gpu";

export interface TaskContext {
  job: Job;
  update(patch: Partial<Job>, throttle?: boolean): void;
  /** registers a child process so cancel() can kill it */
  track(child: ChildProcess): void;
  cancelled(): boolean;
}
export type TaskRunner = (ctx: TaskContext) => Promise<void>;

class JobQueue extends EventEmitter {
  private jobs = new Map<string, Job>();
  private tunnels = new Map<string, Tunnel>();
  private tasks = new Map<string, TaskRunner>();
  private procs = new Map<string, Set<ChildProcess>>();
  private waiters = new Map<string, ((job: Job) => void)[]>();
  private pending: Record<Lane, string[]> = { download: [], gpu: [] };
  private running: Record<Lane, number> = { download: 0, gpu: 0 };
  private lastEmit = new Map<string, number>();
  private owners = new Map<string, string>();

  private limit(lane: Lane) {
    return lane === "gpu" ? 1 : config.maxConcurrent;
  }

  private track(id: string, child: ChildProcess) {
    const set = this.procs.get(id) ?? new Set();
    set.add(child);
    this.procs.set(id, set);
    child.on("close", () => set.delete(child));
  }

  /** all jobs, or only those owned by `owner` (public mode scoping) */
  list(owner?: string) {
    const all = [...this.jobs.values()];
    return (owner ? all.filter((j) => this.owners.get(j.id) === owner) : all).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  ownerOf(id: string) {
    return this.owners.get(id);
  }

  /** jobs whose tunnel has expired (public mode deletes them and their files) */
  expired(now = Date.now()) {
    return [...this.tunnels.values()].filter((t) => t.exp < now);
  }

  get(id: string) {
    return this.jobs.get(id) ?? null;
  }

  /** Starts (or returns the existing) job for a tunnel. */
  start(tunnel: Tunnel, tunnelUrl: string): Job {
    if (tunnel.jobId) {
      const existing = this.jobs.get(tunnel.jobId);
      if (existing && existing.status !== "cancelled" && existing.status !== "error") return existing;
    }
    const now = new Date().toISOString();
    const job: Job = {
      id: tunnel.id,
      kind: "download",
      tunnelId: tunnel.id,
      tunnelUrl,
      url: tunnel.request.url,
      service: tunnel.service,
      title: tunnel.title,
      filename: tunnel.filename,
      mode: tunnel.request.downloadMode,
      status: "queued",
      stage: "waiting in queue",
      percent: null,
      downloadedBytes: null,
      totalBytes: null,
      speed: null,
      eta: null,
      error: null,
      mediaId: null,
      createdAt: now,
      updatedAt: now,
    };
    tunnel.jobId = job.id;
    if (tunnel.owner) this.owners.set(job.id, tunnel.owner);
    this.jobs.set(job.id, job);
    this.tunnels.set(job.id, tunnel);
    this.pending.download.push(job.id);
    this.emit("update", job);
    this.pump();
    return job;
  }

  /** Queues a non-download task (e.g. an upscale) that shows up in the processing queue like any job. */
  startTask(meta: Pick<Job, "url" | "service" | "title" | "filename">, run: TaskRunner, lane: Lane = "gpu"): Job {
    const now = new Date().toISOString();
    const job: Job = {
      id: crypto.randomBytes(12).toString("base64url"),
      kind: "enhance",
      tunnelId: "",
      tunnelUrl: "",
      ...meta,
      mode: "auto",
      status: "queued",
      stage: "waiting in queue",
      percent: null,
      downloadedBytes: null,
      totalBytes: null,
      speed: null,
      eta: null,
      error: null,
      mediaId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(job.id, job);
    this.tasks.set(job.id, run);
    this.pending[lane].push(job.id);
    this.emit("update", job);
    this.pump();
    return job;
  }

  waitFor(id: string): Promise<Job> {
    const job = this.jobs.get(id);
    if (!job) return Promise.reject(new Error("no such job"));
    if (TERMINAL.includes(job.status)) return Promise.resolve(job);
    return new Promise((resolve) => this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]));
  }

  cancel(id: string) {
    const job = this.jobs.get(id);
    if (!job || TERMINAL.includes(job.status)) return job ?? null;
    for (const lane of Object.keys(this.pending) as Lane[]) this.pending[lane] = this.pending[lane].filter((p) => p !== id);
    for (const proc of this.procs.get(id) ?? []) killTree(proc);
    this.update(job, { status: "cancelled", stage: "cancelled", speed: null, eta: null });
    return job;
  }

  remove(id: string) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (!TERMINAL.includes(job.status)) this.cancel(id);
    this.jobs.delete(id);
    this.tunnels.delete(id);
    this.tasks.delete(id);
    this.emit("remove", job);
    this.owners.delete(id);
    return true;
  }

  private update(job: Job, patch: Partial<Job>, throttle = false) {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    const now = Date.now();
    if (throttle && now - (this.lastEmit.get(job.id) ?? 0) < 250) return;
    this.lastEmit.set(job.id, now);
    this.emit("update", job);
    if (TERMINAL.includes(job.status)) {
      for (const resolve of this.waiters.get(job.id) ?? []) resolve(job);
      this.waiters.delete(job.id);
    }
  }

  private pump() {
    for (const lane of Object.keys(this.pending) as Lane[]) {
      while (this.running[lane] < this.limit(lane) && this.pending[lane].length) {
        const id = this.pending[lane].shift()!;
        const job = this.jobs.get(id);
        if (!job || job.status !== "queued") continue;
        const tunnel = this.tunnels.get(id);
        const task = this.tasks.get(id);
        let work: Promise<void>;
        if (task) {
          work = task({
            job,
            update: (patch, throttle) => this.update(job, patch, throttle),
            track: (child) => this.track(job.id, child),
            cancelled: () => cancelled(job),
          });
        } else if (tunnel) {
          work = this.execute(job, tunnel);
        } else continue;
        this.running[lane]++;
        work
          .catch((err) => {
            console.error(`[job ${job.id}]`, err);
            for (const proc of this.procs.get(job.id) ?? []) killTree(proc); // don't leave helpers running
            const code = typeof err === "string" && err.startsWith("error.") ? err : "error.api.fetch.critical";
            if (!TERMINAL.includes(job.status)) this.update(job, { status: "error", error: code, stage: "failed", speed: null, eta: null });
          })
          .finally(() => {
            this.running[lane]--;
            this.procs.delete(job.id);
            this.tasks.delete(job.id);
            this.pump();
          });
      }
    }
  }

  private download(job: Job, tunnel: Tunnel): Promise<{ file: string | null; errText: string }> {
    return new Promise((resolve) => {
      if (tunnel.home) fs.mkdirSync(tunnel.home, { recursive: true });
      const child = spawn(config.ytdlp, downloadArgs(tunnel.request, tunnel.request.url, tunnel.home), { env: childEnv, windowsHide: true });
      this.track(job.id, child);
      let file: string | null = null;
      let errText = "";
      let part = 0;

      const onLine = (line: string) => {
        if (line.startsWith(PROGRESS_PREFIX)) {
          const [done, total, estimate, speed, eta] = line.slice(PROGRESS_PREFIX.length).split("|");
          const totalBytes = num(total) ?? num(estimate);
          const downloadedBytes = num(done);
          const percent = totalBytes && downloadedBytes !== null ? Math.min(100, (downloadedBytes / totalBytes) * 100) : null;
          this.update(job, { downloadedBytes, totalBytes, percent, speed: num(speed), eta: num(eta) }, true);
          return;
        }
        if (line.startsWith(FILE_PREFIX)) {
          file = line.slice(FILE_PREFIX.length).trim();
          return;
        }
        const already = /^\[download\] (.+) has already been downloaded/.exec(line);
        if (already) file ??= path.resolve(tunnel.home ?? config.mediaDir, already[1]);
        if (line.startsWith("[download] Destination:")) {
          part++;
          this.update(job, { status: "downloading", stage: part > 1 ? `downloading part ${part}` : "downloading", percent: 0 });
        } else if (/^\[(Merger|VideoConvertor|VideoRemuxer)\]/.test(line)) {
          this.update(job, { status: "processing", stage: "merging video and audio", percent: null, speed: null, eta: null });
        } else if (line.startsWith("[ExtractAudio]")) {
          this.update(job, { status: "processing", stage: "converting audio", percent: null, speed: null, eta: null });
        } else if (/^\[(EmbedSubtitle|EmbedThumbnail|Metadata|FixupM3u8|FixupM4a)\]/.test(line)) {
          this.update(job, { status: "processing", stage: "finishing up", percent: null, speed: null, eta: null });
        } else if (/ERROR:|WARNING:/.test(line)) {
          errText = (errText + "\n" + line).slice(-4000);
        }
      };

      const attach = (stream: NodeJS.ReadableStream | null) => {
        let buf = "";
        stream?.setEncoding("utf8");
        stream?.on("data", (d: string) => {
          buf += d;
          const lines = buf.split(/\r?\n|\r/);
          buf = lines.pop() ?? "";
          for (const l of lines) if (l.trim()) onLine(l.trim());
        });
        stream?.on("end", () => buf.trim() && onLine(buf.trim()));
      };
      attach(child.stdout);
      attach(child.stderr);

      child.on("error", (err) => resolve({ file: null, errText: String(err) }));
      child.on("close", (code) => resolve({ file: code === 0 ? file : null, errText: errText || `yt-dlp exited with ${code}` }));
    });
  }

  private async execute(job: Job, tunnel: Tunnel) {
    this.update(job, { status: "downloading", stage: "starting" });
    const { file, errText } = await this.download(job, tunnel);
    if (cancelled(job)) return;
    if (!file || !fs.existsSync(file)) {
      this.update(job, { status: "error", error: classifyError(errText), stage: "failed", speed: null, eta: null });
      return;
    }

    this.update(job, { status: "processing", stage: "checking file", percent: null, speed: null, eta: null });
    let finalFile = file;
    let info = await ffprobe(finalFile);
    let wasRemuxed = false;
    let strippedMeta = false;
    const wantStripMeta = tunnel.request.disableMetadata;

    if (tunnel.request.downloadMode === "mute" && info?.hasAudio) {
      this.update(job, { stage: wantStripMeta ? "removing audio & metadata" : "removing audio" });
      if (await stripAudio(finalFile, { stripMetadata: wantStripMeta })) {
        info = await ffprobe(finalFile);
        if (wantStripMeta) strippedMeta = true;
      }
    }
    if (tunnel.request.remuxFragmented && info?.fragmented) {
      this.update(job, { stage: wantStripMeta ? "remuxing & stripping metadata" : "remuxing for instant seeking" });
      wasRemuxed = await remuxFaststart(finalFile, { stripMetadata: wantStripMeta });
      if (wasRemuxed) {
        info = await ffprobe(finalFile);
        if (wantStripMeta) strippedMeta = true;
      }
    }
    if (wantStripMeta && !strippedMeta) {
      this.update(job, { stage: "stripping metadata" });
      if (await stripMetadata(finalFile)) {
        info = await ffprobe(finalFile);
        strippedMeta = true;
      }
    }
    if (
      tunnel.request.convertGif &&
      tunnel.request.downloadMode !== "audio" &&
      info &&
      info.hasVideo &&
      !info.hasAudio &&
      info.durationSec !== null &&
      info.durationSec > 0 &&
      info.durationSec <= 30
    ) {
      this.update(job, { stage: "converting looping video to gif" });
      const gifPath = await convertToGif(finalFile);
      if (gifPath) {
        finalFile = gifPath;
        info = await ffprobe(finalFile);
      }
    }
    if (cancelled(job)) return;

    const media = await registerFile(finalFile, {
      sourceUrl: tunnel.request.url,
      platform: tunnel.service,
      title: tunnel.title,
      wasRemuxed,
      probe: info,
    });
    const stageNotes = [
      wasRemuxed ? "remuxed for seeking" : null,
      strippedMeta ? "metadata stripped" : null,
      finalFile.endsWith(".gif") ? "converted to gif" : null,
    ].filter(Boolean);
    this.update(job, {
      status: "done",
      stage: stageNotes.length ? `done · ${stageNotes.join(" · ")}` : "done",
      percent: 100,
      filename: media.filename,
      totalBytes: media.sizeBytes,
      downloadedBytes: media.sizeBytes,
      speed: null,
      eta: null,
      mediaId: media.id,
    });
  }

  /** Absolute file path of a finished job. */
  async fileFor(job: Job) {
    if (job.status !== "done" || !job.mediaId) return null;
    const { stores } = await import("../storage/adapters.js");
    const media = await stores.catalog.getMediaById(job.mediaId);
    return media ? { path: stores.storage.localPath(media.storageKey), media } : null;
  }
}

export const queue = new JobQueue();
