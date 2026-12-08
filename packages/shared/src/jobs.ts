import type { DownloadMode } from "./cobalt.js";

/** extension: processing queue (cobalt has no server-side queue API). */
export type JobStatus = "queued" | "downloading" | "processing" | "done" | "error" | "cancelled";

export interface Job {
  id: string;
  /** "download" (cobalt tunnel) or "enhance" (upscale of a library item); missing = download */
  kind?: "download" | "enhance";
  tunnelId: string;
  /** signed `/tunnel` url; GET it to save the finished file */
  tunnelUrl: string;
  url: string;
  service: string;
  title: string;
  filename: string;
  mode: DownloadMode;
  status: JobStatus;
  /** short human text, e.g. "merging formats" */
  stage: string;
  /** 0–100 for the current part, null while unknown */
  percent: number | null;
  downloadedBytes: number | null;
  totalBytes: number | null;
  /** bytes per second */
  speed: number | null;
  /** seconds */
  eta: number | null;
  /** error code (error.api.*) when status is "error" */
  error: string | null;
  mediaId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobEvent {
  type: "snapshot" | "update" | "remove";
  jobs: Job[];
}
