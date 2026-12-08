import { API_BASE } from "../../lib/api";

export interface ResolvedStream {
  streamId: string;
  playbackUrl: string;
  isHls: boolean;
  title: string;
  platform: string;
  extractorId: string | null;
  uploader: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  thumb: string | null;
  sourceUrl: string;
}

export async function resolveDirectStream(
  url: string,
  signal?: AbortSignal,
): Promise<{ ok: true; stream: ResolvedStream } | { ok: false; code: string }> {
  try {
    const res = await fetch(`${API_BASE}/api/play/resolve`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
      signal,
    });
    const data = (await res.json().catch(() => null)) as
      | ResolvedStream
      | { status?: string; error?: { code?: string } }
      | null;

    if (!res.ok || !data || "error" in data || !("playbackUrl" in data)) {
      const code =
        data && "error" in data && typeof data.error?.code === "string"
          ? data.error.code
          : `HTTP ${res.status}`;
      return { ok: false, code };
    }
    return { ok: true, stream: data };
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") {
      return { ok: false, code: "aborted" };
    }
    return { ok: false, code: "error.api.unreachable" };
  }
}
