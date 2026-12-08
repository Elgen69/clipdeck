import crypto from "node:crypto";
import type { ResolvedRequest } from "@vpd/shared";
import { config } from "./config.js";

/**
 * A tunnel is a signed, expiring handle for one piece of media. `GET /tunnel` streams it,
 * starting the download job on first use (cobalt semantics). Kept in memory only.
 */
export interface Tunnel {
  id: string;
  exp: number;
  request: ResolvedRequest;
  service: string;
  title: string;
  filename: string;
  thumb?: string;
  jobId: string | null;
  /** who may see the job in /api/jobs (see guard.clientOwner) */
  owner?: string;
  /** public mode: private download folder, deleted with the tunnel */
  home?: string;
}

const tunnels = new Map<string, Tunnel>();

const sign = (id: string, exp: number) =>
  crypto.createHmac("sha256", config.tunnelSecret).update(`${id}.${exp}`).digest("base64url").slice(0, 32);

export function createTunnel(t: Omit<Tunnel, "id" | "exp" | "jobId">): Tunnel {
  const tunnel: Tunnel = { ...t, id: crypto.randomBytes(12).toString("base64url"), exp: Date.now() + config.tunnelLifespan * 1000, jobId: null };
  tunnels.set(tunnel.id, tunnel);
  return tunnel;
}

export function tunnelUrl(base: string, t: Tunnel) {
  return `${base}/tunnel?id=${t.id}&exp=${t.exp}&sig=${sign(t.id, t.exp)}`;
}

export type TunnelLookup = { ok: true; tunnel: Tunnel } | { ok: false; status: 401 | 404 };

export function verifyTunnel(params: URLSearchParams): TunnelLookup {
  const id = params.get("id") ?? "";
  const exp = Number(params.get("exp"));
  const sig = params.get("sig") ?? "";
  const tunnel = tunnels.get(id);
  if (!tunnel || tunnel.exp !== exp) return { ok: false, status: 404 };
  const expected = Buffer.from(sign(id, exp));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return { ok: false, status: 401 };
  return { ok: true, tunnel };
}

export function getTunnel(id: string) {
  return tunnels.get(id) ?? null;
}

/** Expired tunnels are forgotten; their downloaded files stay in the library. */
setInterval(() => {
  const now = Date.now();
  for (const [id, t] of tunnels) if (t.exp < now) tunnels.delete(id);
}, 60_000).unref();
