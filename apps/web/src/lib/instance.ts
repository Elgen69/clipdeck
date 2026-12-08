import { useEffect, useState } from "react";
import type { InstanceFeatures, Job } from "@vpd/shared";
import { getInstanceInfo, mediaDownloadUrl } from "./api";

const LOCAL: InstanceFeatures = { mode: "local", library: true, serverEnhance: true, cookies: true };

let current: InstanceFeatures = LOCAL;
let loading: Promise<InstanceFeatures> | null = null;
const listeners = new Set<(f: InstanceFeatures) => void>();

function load() {
  loading ??= getInstanceInfo()
    .then((info) => info.vpd ?? LOCAL)
    .catch(() => LOCAL)
    .then((f) => {
      current = f;
      listeners.forEach((l) => l(f));
      return f;
    });
  return loading;
}

export const instanceFeatures = () => current;

export function useInstance(): InstanceFeatures {
  const [f, setF] = useState(current);
  useEffect(() => {
    listeners.add(setF);
    load();
    return () => void listeners.delete(setF);
  }, []);
  return f;
}

export function jobFileUrl(job: Job): string | null {
  if (current.library && job.mediaId) return mediaDownloadUrl(job.mediaId);
  return job.tunnelUrl || null;
}
