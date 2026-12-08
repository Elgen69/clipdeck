import type { DownloadMode } from "./download.js";

/** Server-side processing queue types. */
export type JobStatus = "queued" | "downloading" | "processing" | "done" | "error" | "cancelled";

export interface Job {
  id: string;
  kind?: "download" | "enhance";
  tunnelId: string;
  tunnelUrl: string;
  url: string;
  service: string;
  title: string;
  filename: string;
  mode: DownloadMode;
  status: JobStatus;
  stage: string;
  percent: number | null;
  downloadedBytes: number | null;
  totalBytes: number | null;
  speed: number | null;
  eta: number | null;
  error: string | null;
  mediaId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobEvent {
  type: "snapshot" | "update" | "remove";
  jobs: Job[];
}
