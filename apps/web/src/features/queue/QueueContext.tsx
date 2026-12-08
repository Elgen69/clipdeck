import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Job } from "@vpd/shared";
import { saveToDevice, subscribeJobs } from "../../lib/api";
import { jobFileUrl } from "../../lib/instance";
import { getSettings } from "../../lib/settings";

interface QueueState {
  jobs: Job[];
  connected: boolean;
  open: boolean;
  setOpen(open: boolean): void;
  /** Follow a job started from this tab: auto-saves it to the device when done (if enabled). */
  track(jobId: string): void;
}

const Ctx = createContext<QueueState | null>(null);

export const tunnelIdFromUrl = (url: string) => {
  try {
    return new URL(url).searchParams.get("id");
  } catch {
    return null;
  }
};

export function QueueProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<Map<string, Job>>(new Map());
  const [connected, setConnected] = useState(false);
  const [open, setOpen] = useState(false);
  const tracked = useRef(new Set<string>());
  const jobsRef = useRef(jobs);
  jobsRef.current = jobs;

  const maybeSave = useCallback((job: Job) => {
    if (job.status === "error" || job.status === "cancelled") tracked.current.delete(job.id);
    if (job.status !== "done" || !tracked.current.has(job.id)) return;
    tracked.current.delete(job.id);
    const url = jobFileUrl(job);
    if (url && getSettings().autoSave) saveToDevice(url, job.filename);
  }, []);

  useEffect(
    () =>
      subscribeJobs((event) => {
        setJobs((prev) => {
          const next = event.type === "snapshot" ? new Map<string, Job>() : new Map(prev);
          for (const job of event.jobs) {
            if (event.type === "remove") next.delete(job.id);
            else next.set(job.id, job);
          }
          return next;
        });
        if (event.type !== "remove") event.jobs.forEach(maybeSave);
      }, setConnected),
    [maybeSave],
  );

  const track = useCallback(
    (jobId: string) => {
      tracked.current.add(jobId);
      const known = jobsRef.current.get(jobId);
      if (known) maybeSave(known);
      if (getSettings().openQueueOnStart) setOpen(true);
    },
    [maybeSave],
  );

  const value = useMemo<QueueState>(
    () => ({
      jobs: [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      connected,
      open,
      setOpen,
      track,
    }),
    [jobs, connected, open, track],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useQueue() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useQueue outside QueueProvider");
  return ctx;
}
