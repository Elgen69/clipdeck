import { useEffect, useState } from "react";
import { errorMessage, type MediaItem } from "@vpd/shared";
import { formatBytes, formatDuration, importMedia } from "../../lib/api";

const ALLOWED_EXTS = new Set([
  ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".flv", ".gif",
  ".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac", ".aac",
]);

const AUDIO_EXTS = new Set([".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac", ".aac"]);

interface LocalProbe {
  thumbDataUrl: string | null;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  isAudioOnly: boolean;
}

export interface LocalFileModalProps {
  file: File;
  mode: "import" | "remux";
  maxUploadBytes?: number;
  libraryCount?: number;
  libraryMax?: number;
  defaultStripMetadata?: boolean;
  onClose: () => void;
  onImported?: (item: MediaItem) => void;
  onConfirmRemux?: (opts: { stripMetadata: boolean }) => void;
}

function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

/** Validates a local PC file in the browser, previews its frame/metadata, and lets the user choose what to do with it. */
export function LocalFileModal({
  file,
  mode,
  maxUploadBytes = 2 * 1024 * 1024 * 1024,
  libraryCount = 0,
  libraryMax = 0,
  defaultStripMetadata = false,
  onClose,
  onImported,
  onConfirmRemux,
}: LocalFileModalProps) {
  const ext = getExt(file.name);
  const [title, setTitle] = useState(() => file.name.replace(/\.[^.]+$/, ""));
  const [tagsText, setTagsText] = useState("");
  const [notes, setNotes] = useState("");
  const [stripMetadata, setStripMetadata] = useState(defaultStripMetadata);
  const [autoRemux, setAutoRemux] = useState(true);
  const [probe, setProbe] = useState<LocalProbe | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const extValid = ALLOWED_EXTS.has(ext);
  const sizeValid = file.size > 0 && file.size <= maxUploadBytes;
  const libraryFull = libraryMax > 0 && libraryCount >= libraryMax;
  const validationError = !extValid
    ? `unsupported file type (${ext || "unknown"}). choose a video or audio file.`
    : file.size === 0
      ? "this file is empty (0 bytes)."
      : !sizeValid
        ? `file is ${formatBytes(file.size)}, which exceeds the ${formatBytes(maxUploadBytes)} upload limit.`
        : null;

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  // Client-side preview probe (zero upload needed to validate & preview frame)
  useEffect(() => {
    if (!extValid || file.size === 0) return;
    if (AUDIO_EXTS.has(ext)) {
      const url = URL.createObjectURL(file);
      const audio = document.createElement("audio");
      audio.preload = "metadata";
      audio.src = url;
      audio.onloadedmetadata = () => {
        setProbe({
          thumbDataUrl: null,
          width: null,
          height: null,
          durationSec: Number.isFinite(audio.duration) ? audio.duration : null,
          isAudioOnly: true,
        });
        URL.revokeObjectURL(url);
      };
      audio.onerror = () => {
        setProbe({ thumbDataUrl: null, width: null, height: null, durationSec: null, isAudioOnly: true });
        URL.revokeObjectURL(url);
      };
      return () => URL.revokeObjectURL(url);
    }

    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.src = url;

    let done = false;
    const finish = (thumbDataUrl: string | null) => {
      if (done) return;
      done = true;
      setProbe({
        thumbDataUrl,
        width: video.videoWidth || null,
        height: video.videoHeight || null,
        durationSec: Number.isFinite(video.duration) ? video.duration : null,
        isAudioOnly: !video.videoWidth,
      });
      URL.revokeObjectURL(url);
    };

    video.onloadedmetadata = () => {
      const seekTo = Number.isFinite(video.duration) && video.duration > 2 ? Math.min(3, video.duration * 0.1) : 0;
      if (seekTo > 0) {
        video.currentTime = seekTo;
      } else {
        video.onseeked?.(new Event("seeked"));
      }
    };
    video.onseeked = () => {
      try {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          const w = Math.min(320, video.videoWidth);
          const h = Math.max(2, Math.round((video.videoHeight / video.videoWidth) * w));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx?.drawImage(video, 0, 0, w, h);
          finish(canvas.toDataURL("image/jpeg", 0.8));
          return;
        }
      } catch {
        /* ignore canvas capture errors */
      }
      finish(null);
    };
    video.onerror = () => finish(null);

    return () => {
      done = true;
      URL.revokeObjectURL(url);
    };
  }, [ext, extValid, file]);

  const handleImport = async () => {
    if (validationError || libraryFull || busy) return;
    setBusy(true);
    setError(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const item = await importMedia(file, {
        title: title.trim() || file.name.replace(/\.[^.]+$/, ""),
        tags,
        notes: notes.trim() || undefined,
        stripMetadata,
        autoRemux,
      });
      onImported?.(item);
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "error.api.fetch.critical";
      setError(
        msg === "error.library.full"
          ? `library limit reached (${libraryMax} items). delete an item first or increase LIBRARY_MAX_ITEMS.`
          : errorMessage(msg),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" /* outside clicks never close dialogs (AGENTS.md) */>
      <div className="modal-card" role="dialog" aria-label={mode === "import" ? "add file to library" : "validate local file"}>
        <div className="modal-head">
          <h2>{mode === "import" ? "add video to library" : "confirm local file"}</h2>
          <button type="button" className="btn sm" disabled={busy} onClick={onClose}>
            close
          </button>
        </div>

        <div className="modal-preview-row">
          <div className="modal-thumb">
            {probe?.thumbDataUrl ? (
              <img src={probe.thumbDataUrl} alt="" />
            ) : (
              <span>{probe?.isAudioOnly ? "audio" : ext.replace(".", "") || "file"}</span>
            )}
            {probe?.durationSec !== null && probe?.durationSec !== undefined && (
              <span className="thumb-dur">{formatDuration(probe.durationSec)}</span>
            )}
          </div>
          <div className="modal-file-meta">
            <div className="modal-file-name" title={file.name}>
              {file.name}
            </div>
            <div className="lib-meta" style={{ marginTop: 4 }}>
              <span className="lib-badge">{ext.replace(".", "") || "unknown"}</span>
              <span>{formatBytes(file.size)}</span>
              {probe?.width && probe?.height && (
                <span>
                  {probe.width}×{probe.height}
                </span>
              )}
              {probe?.durationSec !== null && probe?.durationSec !== undefined && (
                <span>{formatDuration(probe.durationSec)}</span>
              )}
            </div>
            {!validationError && (
              <div className="modal-ok-note">
                validated locally — choose what to do with this file below.
              </div>
            )}
          </div>
        </div>

        {validationError && <div className="section lib-error" style={{ marginBottom: 12 }}>{validationError}</div>}
        {libraryFull && !validationError && (
          <div className="section lib-error" style={{ marginBottom: 12 }}>
            library limit reached ({libraryCount}/{libraryMax} items). delete an item to add more.
          </div>
        )}

        {!validationError && (
          <div className="modal-fields">
            <label className="modal-field">
              <span>title (searchable in catalog &amp; future vector db)</span>
              <input
                type="text"
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={busy}
              />
            </label>

            <label className="modal-field">
              <span>tags (comma separated)</span>
              <input
                type="text"
                className="input"
                placeholder="drama, edit-clip, b-roll"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                disabled={busy}
              />
            </label>

            <label className="modal-field">
              <span>notes (optional — indexed for search)</span>
              <input
                type="text"
                className="input"
                placeholder="short memo or transcript keywords..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                disabled={busy}
              />
            </label>

            <label className="modal-check">
              <input
                type="checkbox"
                checked={stripMetadata}
                onChange={(e) => setStripMetadata(e.target.checked)}
                disabled={busy}
              />
              <span>strip all metadata (-map_metadata -1) — clean for editing &amp; reposting</span>
            </label>

            <label className="modal-check">
              <input
                type="checkbox"
                checked={autoRemux}
                onChange={(e) => setAutoRemux(e.target.checked)}
                disabled={busy}
              />
              <span>auto-remux if fragmented (+faststart for instant scrubbing)</span>
            </label>
          </div>
        )}

        {busy && (
          <div style={{ margin: "10px 0" }}>
            <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
              importing, probing &amp; generating thumbnail...
            </div>
            <div className="progress indeterminate">
              <div />
            </div>
          </div>
        )}

        {error && (
          <div className="section lib-error" style={{ marginTop: 10, marginBottom: 0 }}>
            {error}
          </div>
        )}

        <div className="modal-actions">
          {mode === "remux" && onConfirmRemux && (
            <button
              type="button"
              className="btn primary"
              disabled={Boolean(validationError) || busy}
              onClick={() => onConfirmRemux({ stripMetadata })}
            >
              remux &amp; download
            </button>
          )}
          {onImported && (
            <button
              type="button"
              className={`btn${mode === "import" ? " primary" : ""}`}
              disabled={Boolean(validationError) || libraryFull || busy}
              onClick={() => void handleImport()}
            >
              {busy ? "adding..." : "add to library"}
            </button>
          )}
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            cancel
          </button>
        </div>
      </div>
    </div>
  );
}
