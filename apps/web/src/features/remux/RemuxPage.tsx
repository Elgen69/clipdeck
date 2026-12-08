import { useRef, useState, type DragEvent } from "react";
import { errorMessage, type MediaItem } from "@vpd/shared";
import { formatBytes, formatDuration, remuxFile, saveToDevice, type ProbeSummary, type RemuxResult } from "../../lib/api";
import { navigate } from "../../lib/router";
import { LocalFileModal } from "../library/LocalFileModal";
import "../library/library.css";
import "./remux.css";

const ACCEPTED_EXTS = ".mp4,.m4v,.mov,.webm,.mkv,.mp3,.m4a,.ogg,.opus,.wav";

function ProbeCard({ label, probe }: { label: string; probe: ProbeSummary | null }) {
  return (
    <div className="probe-box">
      <div className="probe-head">{label}</div>
      {!probe ? (
        <div className="muted" style={{ fontSize: 12 }}>no probe metadata</div>
      ) : (
        <>
          <div className="probe-row">
            <span className="muted">brand</span>
            <span>{probe.majorBrand ?? "—"}</span>
          </div>
          <div className="probe-row">
            <span className="muted">fragmented</span>
            <span className={probe.fragmented ? "probe-warn" : "probe-ok"}>
              {probe.fragmented ? "yes" : "no"}
            </span>
          </div>
          <div className="probe-row">
            <span className="muted">duration</span>
            <span>{probe.durationSec !== null ? formatDuration(probe.durationSec) : "—"}</span>
          </div>
          <div className="probe-row">
            <span className="muted">size</span>
            <span>{formatBytes(probe.sizeBytes) || "—"}</span>
          </div>
          <div className="probe-row">
            <span className="muted">codecs</span>
            <span>{[probe.videoCodec, probe.audioCodec].filter(Boolean).join(" / ") || "—"}</span>
          </div>
        </>
      )}
    </div>
  );
}

export default function RemuxPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [stripMetadata, setStripMetadata] = useState(true);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [busyFile, setBusyFile] = useState<File | null>(null);
  const [result, setResult] = useState<RemuxResult | null>(null);
  const [importedItem, setImportedItem] = useState<MediaItem | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const runRemux = async (file: File, strip: boolean) => {
    setPendingFile(null);
    setBusyFile(file);
    setResult(null);
    setImportedItem(null);
    setErrorCode(null);
    try {
      const res = await remuxFile(file, { stripMetadata: strip });
      setResult(res);
      saveToDevice(res.blob, res.filename);
    } catch (err) {
      setErrorCode(err instanceof Error ? err.message : "error.api.fetch.critical");
    } finally {
      setBusyFile(null);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (busyFile) return;
    const f = e.dataTransfer?.files?.[0];
    if (f) setPendingFile(f);
  };

  return (
    <div className="page">
      <div className="remux-title-row">
        <h1 className="page-title">remux</h1>
        <span className="beta-pill">beta</span>
      </div>

      <div className="section">
        <div className="section-title">lossless container repair</div>
        <div className="section-desc">
          rewrites your media file into a clean container without re-encoding a single video or audio frame.
          use this to fix clips that refuse to seek or scrub, show a missing or wrong duration, or have broken timestamps.
          runs locally through ffmpeg (<kbd>-c copy -movflags +faststart</kbd>).
        </div>
        <label className="toggle-row" style={{ cursor: "pointer" }}>
          <span>
            <strong style={{ fontSize: 12.5 }}>strip all metadata by default</strong>
            <span className="muted" style={{ display: "block", fontSize: 11.5, marginTop: 2 }}>
              wipes source container tags, comments, encoder info &amp; chapters (-map_metadata -1) for clean editing/reposting.
            </span>
          </span>
          <input
            type="checkbox"
            checked={stripMetadata}
            onChange={(e) => setStripMetadata(e.target.checked)}
            style={{ width: 16, height: 16, accentColor: "var(--accent)" }}
          />
        </label>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        style={{ display: "none" }}
        accept={ACCEPTED_EXTS}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) setPendingFile(f);
          e.target.value = "";
        }}
      />

      <div
        role="button"
        tabIndex={0}
        className={`remux-drop ${dragOver ? "drag-over" : ""}`}
        onClick={() => !busyFile && fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === " ") && !busyFile) {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (!busyFile) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        <div className="remux-drop-title">
          {busyFile ? `remuxing ${busyFile.name}...` : "drop a media file here or click to choose"}
        </div>
        <div className="remux-drop-sub">
          {busyFile
            ? `${formatBytes(busyFile.size)} — copying streams and rebuilding seek tables`
            : "validates your file first and lets you remux, strip metadata, or add it straight to your library."}
        </div>
        {!busyFile && (
          <button
            type="button"
            className="btn primary"
            onClick={(e) => {
              e.stopPropagation();
              fileInputRef.current?.click();
            }}
          >
            choose file
          </button>
        )}
        <div className="remux-formats">
          accepts .mp4 .m4v .mov .webm .mkv .mp3 .m4a .ogg .opus .wav
        </div>
      </div>

      {busyFile && (
        <div className="section">
          <div className="section-title">processing</div>
          <div className="section-desc">
            uploading to local api and rewriting container headers...
          </div>
          <div className="progress indeterminate">
            <div />
          </div>
        </div>
      )}

      {errorCode && (
        <div className="section remux-error">
          <div className="section-title">remux failed</div>
          <div style={{ fontSize: 12.5, marginTop: 4 }}>{errorMessage(errorCode)}</div>
          <div className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
            code: <code>{errorCode}</code>
          </div>
        </div>
      )}

      {importedItem && (
        <div className="section">
          <div className="section-title">added to library — {importedItem.title}</div>
          <div className="section-desc">
            saved into your catalog with thumbnail and searchable metadata.
          </div>
          <div className="remux-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => navigate(`/player/${encodeURIComponent(importedItem.id)}`)}
            >
              play now
            </button>
            <button type="button" className="btn" onClick={() => navigate("/library")}>
              open library
            </button>
          </div>
        </div>
      )}

      {result && (
        <div className="section">
          <div className="section-title">done — {result.filename}</div>
          <div className="section-desc">
            repaired container saved to your device automatically.
          </div>

          <div className="remux-compare">
            <ProbeCard label="before" probe={result.before} />
            <ProbeCard label="after" probe={result.after} />
          </div>

          <div className="remux-actions">
            <button
              type="button"
              className="btn primary"
              onClick={() => saveToDevice(result.blob, result.filename)}
            >
              save again
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setResult(null);
                setErrorCode(null);
                fileInputRef.current?.click();
              }}
            >
              remux another
            </button>
          </div>
        </div>
      )}

      {pendingFile && (
        <LocalFileModal
          file={pendingFile}
          mode="remux"
          defaultStripMetadata={stripMetadata}
          onClose={() => setPendingFile(null)}
          onConfirmRemux={({ stripMetadata: strip }) => {
            setStripMetadata(strip);
            void runRemux(pendingFile, strip);
          }}
          onImported={(item) => {
            setResult(null);
            setErrorCode(null);
            setImportedItem(item);
          }}
        />
      )}
    </div>
  );
}
