import { useEffect, useState } from "react";
import type { InstanceFeatures, Job } from "@vpd/shared";
import { getInstanceInfo, mediaDownloadUrl } from "./api";

/** What the connected API offers (local vs public instance). Until it answers, assume a local instance. */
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

/** Where to fetch a finished job's file: the library on a local instance, the signed tunnel on a public one. */
export function jobFileUrl(job: Job): string | null {
  if (current.library && job.mediaId) return mediaDownloadUrl(job.mediaId);
  return job.tunnelUrl || null;
}
