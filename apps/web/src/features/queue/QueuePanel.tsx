import { useEffect, useRef } from "react";
import { errorMessage, type Job } from "@vpd/shared";
import { IconClose, IconPlay, IconRetry, IconSave, IconStop, IconTrash, IconUpscale } from "../../components/icons";
import { cancelJob, formatBytes, formatDuration, removeJob, saveToDevice, startTunnelJob } from "../../lib/api";
import { jobFileUrl, useInstance } from "../../lib/instance";
import { navigate } from "../../lib/router";
import { useQueue } from "./QueueContext";
import "./queue.css";

const ACTIVE = new Set<Job["status"]>(["queued", "downloading", "processing"]);

export function QueueButton() {
  const { jobs, open, setOpen } = useQueue();
  const active = jobs.filter((j) => ACTIVE.has(j.status)).length;
  return (
    <>
      <button
        className={`queue-fab${active ? " busy" : ""}`}
        onClick={() => setOpen(!open)}
        aria-label="processing queue"
        title="processing queue"
      >
        <IconSave />
        {active > 0 && <span className="queue-count">{active}</span>}
      </button>
      {open && <QueuePanel onClose={() => setOpen(false)} />}
    </>
  );
}

function statusLine(job: Job) {
  if (job.status === "error") return errorMessage(job.error ?? "error.api.fetch.fail");
  if (job.status === "downloading" && job.percent !== null) {
    const parts = [`${job.percent.toFixed(job.percent < 10 ? 1 : 0)}%`];
    if (job.totalBytes) parts.push(`of ${formatBytes(job.totalBytes)}`);
    if (job.speed) parts.push(`${formatBytes(job.speed)}/s`);
    if (job.eta !== null) parts.push(`eta ${formatDuration(job.eta)}`);
    return parts.join(" · ");
  }
  if (job.kind === "enhance" && job.eta !== null && job.status === "processing") return `${job.stage} · eta ${formatDuration(job.eta)}`;
  if (job.status === "done") return [job.stage, formatBytes(job.totalBytes)].filter(Boolean).join(" · ");
  return job.stage;
}

function QueueItem({ job }: { job: Job }) {
  const { library } = useInstance();
  const active = ACTIVE.has(job.status);
  const indeterminate = active && (job.percent === null || (job.status !== "downloading" && job.kind !== "enhance"));
  return (
    <li className={`queue-item status-${job.status}`}>
      <div className="queue-item-head">
        <div className="queue-item-text">
          <div className="queue-title" title={job.filename}>
            {job.title || job.filename}
          </div>
          <div className="queue-sub">
            <span className="queue-service">{job.service}</span>
            <span>{job.kind === "enhance" ? "upscale" : job.mode}</span>
          </div>
        </div>
        <div className="queue-actions">
          {job.status === "done" && jobFileUrl(job) && (
            <>
              {library && job.mediaId && (
                <button className="btn sm icon" title="play" onClick={() => navigate(`/player/${job.mediaId}`)}>
                  <IconPlay width={15} height={15} />
                </button>
              )}
              {job.kind !== "enhance" && (
                <button
                  className="btn sm icon"
                  title="upscale on this device (AI, your GPU)"
                  onClick={() => navigate(`/upscale/${encodeURIComponent(jobFileUrl(job)!)}`)}
                >
                  <IconUpscale width={15} height={15} />
                </button>
              )}
              <button className="btn sm icon" title="save to device" onClick={() => saveToDevice(jobFileUrl(job)!, job.filename)}>
                <IconSave width={15} height={15} />
              </button>
            </>
          )}
          {(job.status === "error" || job.status === "cancelled") && job.kind !== "enhance" && (
            <button className="btn sm icon" title="retry" onClick={() => startTunnelJob(job.tunnelId).catch(() => {})}>
              <IconRetry width={15} height={15} />
            </button>
          )}
          {active ? (
            <button className="btn sm icon" title="cancel" onClick={() => cancelJob(job.id)}>
              <IconStop width={15} height={15} />
            </button>
          ) : (
            <button className="btn sm icon" title="remove from queue (keeps the file)" onClick={() => removeJob(job.id)}>
              <IconTrash width={15} height={15} />
            </button>
          )}
        </div>
      </div>
      {active && (
        <div className={`progress${indeterminate ? " indeterminate" : ""}`}>
          <div style={{ width: `${job.percent ?? 0}%` }} />
        </div>
      )}
      <div className="queue-status">{statusLine(job)}</div>
    </li>
  );
}

function QueuePanel({ onClose }: { onClose(): void }) {
  const { jobs, connected } = useQueue();
  const ref = useRef<HTMLDivElement>(null);
  const finished = jobs.filter((j) => !ACTIVE.has(j.status));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="queue-panel" ref={ref} role="dialog" aria-label="processing queue">
      <div className="queue-head">
        <h2>processing queue</h2>
        <span className={`queue-conn${connected ? " on" : ""}`} title={connected ? "connected to api" : "api offline"} />
        <div className="queue-head-actions">
          {finished.length > 0 && (
            <button className="btn sm" onClick={() => finished.forEach((j) => removeJob(j.id))}>
              clear finished
            </button>
          )}
          <button className="btn sm icon" onClick={onClose} aria-label="close">
            <IconClose width={15} height={15} />
          </button>
        </div>
      </div>
      {!connected && <div className="queue-offline">{errorMessage("error.api.unreachable")}</div>}
      {jobs.length === 0 ? (
        <div className="empty-state">
          the queue is empty.
          <br />
          paste a link on the save page to start.
        </div>
      ) : (
        <ul className="queue-list">
          {jobs.map((job) => (
            <QueueItem key={job.id} job={job} />
          ))}
        </ul>
      )}
    </div>
  );
}
