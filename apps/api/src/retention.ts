import fs from "node:fs";
import path from "node:path";
import { config, ephemeralDir } from "./config.js";
import { queue } from "./queue/jobs.js";
import { stores } from "./storage/adapters.js";
import { syncMediaDir } from "./storage/library.js";

/** Public mode: a download lives only as long as its tunnel. Afterwards the job, catalog row and folder go. */
async function sweep() {
  for (const tunnel of queue.expired()) {
    const job = tunnel.jobId ? queue.get(tunnel.jobId) : null;
    if (job) queue.remove(job.id);
    if (job?.mediaId) await stores.catalog.deleteMedia(job.mediaId);
    if (tunnel.home) fs.rmSync(tunnel.home, { recursive: true, force: true });
  }
}

export async function startRetention() {
  if (!config.isPublic) {
    await syncMediaDir();
    return;
  }
  // leftovers from a previous run (crash / restart): their tunnels are gone, so are they
  fs.rmSync(ephemeralDir, { recursive: true, force: true });
  fs.mkdirSync(ephemeralDir, { recursive: true });
  await syncMediaDir(); // drops catalog rows whose files are gone
  setInterval(() => sweep().catch((err) => console.warn("[retention]", err)), 60_000).unref();
  console.log(`public mode: downloads are deleted ${config.tunnelLifespan}s after they're requested (${path.relative(config.mediaDir, ephemeralDir)})`);
}
