import { useEffect, useState } from "react";
import {
  ENHANCE_TARGETS,
  errorMessage,
  estimateSeconds,
  planUpscale,
  type EnhanceCapabilities,
  type EnhanceEngine,
  type EnhanceTarget,
  type MediaItem,
} from "@vpd/shared";
import { enhanceMedia, formatDuration, getEnhanceCapabilities } from "../../lib/api";
import { useQueue } from "../queue/QueueContext";
import "./enhance.css";

const TARGET_LABEL: Record<EnhanceTarget, string> = { auto: "auto", "720": "720p", "1080": "1080p", "1440": "1440p", "2160": "4K" };

/** Upscale a library video into a new file. The original is never modified. */
export default function EnhanceDialog({ media, onClose }: { media: MediaItem; onClose(): void }) {
  const { setOpen } = useQueue();
  const [caps, setCaps] = useState<EnhanceCapabilities | null | undefined>(undefined);
  const [engine, setEngine] = useState<EnhanceEngine>("fast");
  const [target, setTarget] = useState<EnhanceTarget>("auto");
  const [denoise, setDenoise] = useState(true);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getEnhanceCapabilities().then((c) => {
      setCaps(c);
      if (c?.engines.find((e) => e.id === "ai")?.available) setEngine("ai");
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const w = media.width ?? 0;
  const h = media.height ?? 0;
  const plan = w && h ? planUpscale(w, h, target, force) : null;
  const alreadyHd = w && h ? planUpscale(w, h, target, false) === null : false;
  const frames = Math.max(1, Math.round((media.durationSec ?? 0) * 30));

  async function start() {
    setBusy(true);
    setError(null);
    const res = await enhanceMedia(media.id, { engine, target, denoise, force });
    setBusy(false);
    if ("error" in res) {
      setError(errorMessage(res.error));
      return;
    }
    setOpen(true);
    onClose();
  }

  return (
    <div className="dialog-backdrop" /* outside clicks never close dialogs (AGENTS.md) */>
      <div className="dialog enhance" role="dialog" aria-label="upscale">
        <div className="dialog-head">
          <h2>upscale</h2>
          <button type="button" className="btn sm" onClick={onClose}>
            close
          </button>
        </div>

        <div className="enhance-res">
          <span className="enhance-from">{w && h ? `${w}×${h}` : "unknown size"}</span>
          <span className="enhance-arrow">→</span>
          <span className="enhance-to">{plan ? `${plan.width}×${plan.height}` : "—"}</span>
        </div>

        {caps === undefined && <div className="enhance-note">checking what this machine can do…</div>}
        {caps === null && <div className="enhance-error">can't reach the api.</div>}
        {caps && !caps.enabled && <div className="enhance-error">{errorMessage("error.enhance.disabled")}</div>}

        {caps?.enabled && (
          <>
            <div className="enhance-label">engine</div>
            <div className="enhance-engines">
              {caps.engines.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className={`enhance-engine${engine === e.id ? " active" : ""}`}
                  disabled={!e.available}
                  onClick={() => setEngine(e.id)}
                >
                  <span className="enhance-engine-head">
                    <strong>{e.label}</strong>
                    {e.available && w > 0 && <span className="enhance-eta">~{formatDuration(estimateSeconds(e, frames, w, h))}</span>}
                  </span>
                  <span className="enhance-engine-note">{e.note}</span>
                </button>
              ))}
            </div>

            <div className="enhance-label">target</div>
            <div className="enhance-targets">
              {ENHANCE_TARGETS.map((t) => (
                <button key={t} type="button" className={`chip${target === t ? " active" : ""}`} onClick={() => setTarget(t)}>
                  {TARGET_LABEL[t]}
                </button>
              ))}
            </div>

            <div className="enhance-options">
              {engine === "fast" && (
                <label className="enhance-check">
                  <input type="checkbox" checked={denoise} onChange={(e) => setDenoise(e.target.checked)} />
                  clean up compression noise first
                </label>
              )}
              {alreadyHd && (
                <label className="enhance-check">
                  <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
                  already at this resolution: upscale anyway
                </label>
              )}
            </div>

            <div className="enhance-note">
              your original stays untouched; the result is saved as a new library item. the audio is copied as-is, and the video is
              encoded at high quality with <code>{caps.encoder}</code>
              {caps.gpuScaling ? " (GPU scaling on)" : ""}. for quick viewing without converting, use the player's <b>polish</b> (E).
            </div>

            {error && <div className="enhance-error">{error}</div>}

            <div className="enhance-actions">
              <button type="button" className="btn primary" disabled={busy || !plan} onClick={start}>
                {busy ? "starting…" : plan ? `upscale to ${plan.shortSide}p` : "already at this resolution"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
