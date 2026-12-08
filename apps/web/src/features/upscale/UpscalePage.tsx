import { useEffect, useRef, useState, type DragEvent } from "react";
import { ENHANCE_TARGETS, planUpscale, type EnhanceTarget } from "@vpd/shared";
import { formatBytes, formatDuration, saveToDevice } from "../../lib/api";
import { useInstance } from "../../lib/instance";
import { hrefFor } from "../../lib/router";
import { hasWebGPU, listModels, Upscaler, type WebModel } from "./engine";
import { openVideo, renderVideo, type Progress, type SourceInfo } from "./pipeline";
import "./upscale.css";

const TARGET_LABEL: Record<EnhanceTarget, string> = { auto: "auto", "720": "720p", "1080": "1080p", "1440": "1440p", "2160": "4K" };

type Phase = "idle" | "loading" | "ready" | "preview" | "rendering" | "done" | "error";

interface Source {
  blob: Blob;
  name: string;
  url: string;
  video: HTMLVideoElement;
  info: SourceInfo;
}

/** On-device AI upscaling: runs on the visitor's GPU (WebGPU); nothing is uploaded. */
export default function UpscalePage({ src }: { src: string | null }) {
  const instance = useInstance();
  const [gpu, setGpu] = useState<boolean | null>(null);
  const [models, setModels] = useState<WebModel[] | null>(null);
  const [modelId, setModelId] = useState<string>("realesr-general-x4v3");
  const [target, setTarget] = useState<EnhanceTarget>("auto");
  const [source, setSource] = useState<Source | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<{ blob: Blob | null; name: string; url: string | null } | null>(null);
  const [dragging, setDragging] = useState(false);
  const upscaler = useRef<{ id: string; u: Upscaler } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const afterRef = useRef<HTMLCanvasElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    hasWebGPU().then(setGpu);
    listModels().then(setModels);
    return () => {
      abort.current?.abort();
      upscaler.current?.u.dispose();
    };
  }, []);

  // a finished download handed over from the queue: #/upscale/<url>
  useEffect(() => {
    if (!src) return;
    setPhase("loading");
    setMessage("fetching the video…");
    fetch(src)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const cd = /filename\*=UTF-8''([^;]+)/i.exec(r.headers.get("content-disposition") ?? "")?.[1];
        return loadBlob(await r.blob(), cd ? decodeURIComponent(cd) : "video.mp4");
      })
      .catch((e) => fail(`couldn't fetch the video (${String(e.message ?? e)}). the link may have expired.`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  function fail(text: string) {
    setPhase("error");
    setMessage(text);
  }

  async function loadBlob(blob: Blob, name: string) {
    if (source) URL.revokeObjectURL(source.url);
    setResult(null);
    setProgress(null);
    setPhase("loading");
    setMessage("reading the video…");
    const url = URL.createObjectURL(blob);
    try {
      const { video, info } = await openVideo(url);
      if (!info.width || !info.height) throw new Error("no video track");
      setSource({ blob, name, url, video, info });
      setPhase("ready");
      setMessage(null);
    } catch {
      URL.revokeObjectURL(url);
      fail("this file can't be played by your browser, so it can't be upscaled here.");
    }
  }

  async function getUpscaler() {
    const model = models?.find((m) => m.id === modelId);
    if (!model) throw new Error("model missing: run `pnpm models:web`");
    if (upscaler.current?.id === model.id) return upscaler.current.u;
    await upscaler.current?.u.dispose();
    setMessage(`loading ${model.label} on your GPU…`);
    const u = await Upscaler.load(model);
    upscaler.current = { id: model.id, u };
    return u;
  }

  const plan = source ? planUpscale(source.info.width, source.info.height, target, true) : null;
  const frames = source ? Math.floor(source.info.durationSec * source.info.fps) : 0;

  async function preview() {
    if (!source) return;
    setPhase("preview");
    try {
      const u = await getUpscaler();
      setMessage("upscaling one frame…");
      const { video, info } = source;
      video.currentTime = Math.min(info.durationSec / 3, info.durationSec - 0.1);
      await new Promise((r) => video.addEventListener("seeked", r, { once: true }));
      const t0 = performance.now();
      const sr = document.createElement("canvas");
      await u.run(video, info.width, info.height, sr);
      const ms = performance.now() - t0;
      const after = afterRef.current!;
      const before = beforeRef.current!;
      const pw = plan?.width ?? info.width * u.scale;
      const ph = plan?.height ?? info.height * u.scale;
      for (const c of [after, before]) {
        c.width = pw;
        c.height = ph;
      }
      const actx = after.getContext("2d")!;
      actx.imageSmoothingQuality = "high";
      actx.drawImage(sr, 0, 0, pw, ph);
      const bctx = before.getContext("2d")!;
      bctx.imageSmoothingQuality = "high";
      bctx.drawImage(video, 0, 0, pw, ph);
      setMessage(`one frame took ${(ms / 1000).toFixed(2)}s on your GPU → the whole video ≈ ${formatDuration((ms / 1000) * frames)}`);
      setPhase("ready");
    } catch (e) {
      fail(String((e as Error).message ?? e));
    }
  }

  async function start() {
    if (!source || !plan) return;
    const name = `${source.name.replace(/\.[^.]+$/, "")} (AI upscaled ${plan.shortSide}p).mp4`;
    const estimate = (plan.width * plan.height * source.info.fps * 0.16 * source.info.durationSec) / 8;
    let writable: FileSystemWritableFileStream | undefined;
    const picker = (window as Window & { showSaveFilePicker?: (o: unknown) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
    if (estimate > 1.5e9 && picker) {
      try {
        const handle = await picker({ suggestedName: name, types: [{ description: "MP4 video", accept: { "video/mp4": [".mp4"] } }] });
        writable = await handle.createWritable();
      } catch {
        return; // user closed the picker
      }
    }
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase("rendering");
    setProgress({ frame: 0, frames, fps: 0, etaSec: null });
    try {
      const u = await getUpscaler();
      setMessage(null);
      const blob = await renderVideo({
        upscaler: u,
        blob: source.blob,
        video: source.video,
        info: source.info,
        outWidth: plan.width,
        outHeight: plan.height,
        writable,
        signal: ctrl.signal,
        onProgress: setProgress,
      });
      const url = blob ? URL.createObjectURL(blob) : null;
      setResult({ blob, name, url });
      setPhase("done");
      if (blob && url) saveToDevice(url, name);
    } catch (e) {
      if ((e as Error).name === "AbortError") {
        setPhase("ready");
        setMessage("cancelled.");
      } else fail(String((e as Error).message ?? e));
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) loadBlob(file, file.name);
  }

  const busy = phase === "loading" || phase === "preview" || phase === "rendering";
  const model = models?.find((m) => m.id === modelId);

  return (
    <div className="page upscale-page">
      <h1 className="page-title">
        upscale <span className="chip">on this device</span>
      </h1>
      <p className="upscale-lede">
        AI upscaling that runs on <b>your</b> graphics card, right in the browser. Your video never leaves this device.
        {instance.serverEnhance && (
          <>
            {" "}
            For long videos the server upscaler in the <a href={hrefFor("/library")}>library</a> is faster on this machine.
          </>
        )}
      </p>

      {gpu === false && (
        <div className="upscale-warn">
          your browser doesn't expose a GPU to web pages (WebGPU). use a recent Chrome or Edge on desktop, or Safari 26+.
        </div>
      )}
      {models && models.length === 0 && (
        <div className="upscale-warn">
          the AI models aren't built on this server yet. run <code>pnpm models:web</code>.
        </div>
      )}

      {!source && (
        <div
          className={`upscale-drop${dragging ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          onClick={() => fileInput.current?.click()}
        >
          <strong>drop a video here</strong>
          <span>or click to pick one. low-res clips (360p, 480p) gain the most.</span>
        </div>
      )}
      <input
        ref={fileInput}
        type="file"
        accept="video/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) loadBlob(f, f.name);
          e.target.value = "";
        }}
      />

      {source && (
        <section className="section upscale-panel">
          <div className="upscale-file">
            <div>
              <div className="upscale-name">{source.name}</div>
              <div className="upscale-meta">
                {source.info.width}×{source.info.height} · {source.info.fps} fps · {formatDuration(source.info.durationSec)} ·{" "}
                {formatBytes(source.blob.size)}
              </div>
            </div>
            {!busy && (
              <button type="button" className="btn sm" onClick={() => fileInput.current?.click()}>
                change
              </button>
            )}
          </div>

          <div className="upscale-res">
            <span className="upscale-from">
              {source.info.width}×{source.info.height}
            </span>
            <span>→</span>
            <span className="upscale-to">{plan ? `${plan.width}×${plan.height}` : "—"}</span>
          </div>

          <div className="upscale-label">model</div>
          <div className="upscale-models">
            {(models ?? []).map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={busy}
                className={`upscale-model${m.id === modelId ? " active" : ""}`}
                onClick={() => setModelId(m.id)}
              >
                <strong>{m.label}</strong>
                <span>{m.note}</span>
              </button>
            ))}
          </div>

          <div className="upscale-label">target</div>
          <div className="upscale-targets">
            {ENHANCE_TARGETS.map((t) => (
              <button key={t} type="button" disabled={busy} className={`chip${target === t ? " active" : ""}`} onClick={() => setTarget(t)}>
                {TARGET_LABEL[t]}
              </button>
            ))}
          </div>

          <div className="upscale-actions">
            <button type="button" className="btn" disabled={busy || !gpu || !model} onClick={preview}>
              preview one frame
            </button>
            {phase === "rendering" ? (
              <button type="button" className="btn danger" onClick={() => abort.current?.abort()}>
                cancel
              </button>
            ) : (
              <button type="button" className="btn primary" disabled={busy || !gpu || !model || !plan} onClick={start}>
                upscale to {plan?.shortSide ?? ""}p
              </button>
            )}
          </div>

          {progress && phase === "rendering" && (
            <div className="upscale-progress">
              <div className="progress">
                <div style={{ width: `${(progress.frame / progress.frames) * 100}%` }} />
              </div>
              <div className="upscale-meta">
                frame {progress.frame}/{progress.frames} · {progress.fps.toFixed(2)} fps
                {progress.etaSec !== null && ` · about ${formatDuration(progress.etaSec)} left`} · keep this tab open
              </div>
            </div>
          )}

          <div className={`upscale-compare${phase === "preview" || afterRef.current?.width ? "" : " empty"}`}>
            <figure>
              <canvas ref={beforeRef} />
              <figcaption>before (stretched)</figcaption>
            </figure>
            <figure>
              <canvas ref={afterRef} />
              <figcaption>after (AI)</figcaption>
            </figure>
          </div>
        </section>
      )}

      {message && <div className={phase === "error" ? "upscale-warn" : "upscale-note"}>{message}</div>}

      {phase === "done" && result && (
        <section className="section upscale-done">
          <strong>done.</strong> {result.blob ? `${result.name} · ${formatBytes(result.blob.size)}` : `saved to the file you picked.`}
          {result.url && (
            <>
              <video src={result.url} controls className="upscale-result" />
              <button type="button" className="btn primary" onClick={() => saveToDevice(result.url!, result.name)}>
                save again
              </button>
            </>
          )}
        </section>
      )}
    </div>
  );
}
