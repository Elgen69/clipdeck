import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { isLowRes, type MediaItem } from "@vpd/shared";
import {
  deleteMedia,
  formatBytes,
  formatDuration,
  listMediaPage,
  mediaDownloadUrl,
  mediaThumbUrl,
  saveToDevice,
} from "../../lib/api";
import { hrefFor, navigate } from "../../lib/router";
import EnhanceDialog from "../enhance/EnhanceDialog";
import { useQueue } from "../queue/QueueContext";
import { VoiceMatchDialog } from "../voice/VoiceMatchDialog";
import { LocalFileModal } from "./LocalFileModal";
import "./library.css";

const PAGE_SIZE = 24;
const ACCEPT_MEDIA = "video/*,audio/*,.mp4,.m4v,.mov,.webm,.mkv,.avi,.flv,.gif,.mp3,.m4a,.ogg,.opus,.wav,.flac,.aac";

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function MediaThumb({ item }: { item: MediaItem }) {
  const [failed, setFailed] = useState(false);
  const isVideo = Boolean(item.width && item.height);

  return (
    <div className="lib-thumb">
      {isVideo && !failed ? (
        <img
          src={mediaThumbUrl(item.id)}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
        />
      ) : (
        <span>{isVideo ? "video" : "audio"}</span>
      )}
      {item.durationSec !== null && <span className="thumb-dur">{formatDuration(item.durationSec)}</span>}
    </div>
  );
}

export default function LibraryPage() {
  const { jobs } = useQueue();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [items, setItems] = useState<MediaItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState(0);
  const [maxItems, setMaxItems] = useState(200);
  const [maxUploadBytes, setMaxUploadBytes] = useState(2 * 1024 * 1024 * 1024);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [enhancing, setEnhancing] = useState<MediaItem | null>(null);
  const [voiceTarget, setVoiceTarget] = useState<MediaItem | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const queryRef = useRef(debouncedQuery);
  queryRef.current = debouncedQuery;

  // Debounce search input
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query.trim()), 220);
    return () => window.clearTimeout(id);
  }, [query]);

  const fetchItems = useCallback(async (q: string, append = false, offset = 0) => {
    setError(null);
    try {
      const page = await listMediaPage({ query: q, limit: PAGE_SIZE, offset });
      setItems((prev) => (append ? [...prev, ...page.items] : page.items));
      setTotal(page.total);
      setTotalAll(page.totalAll);
      setMaxItems(page.maxItems);
      setMaxUploadBytes(page.maxUploadBytes);
    } catch {
      setError("couldn't reach the library api. make sure the backend is running.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void fetchItems(debouncedQuery, false, 0);
  }, [debouncedQuery, fetchItems]);

  // Auto-refresh when any download or upscale finishes
  const doneCount = jobs.filter((j) => j.status === "done").length;
  const prevDoneRef = useRef(doneCount);
  useEffect(() => {
    if (doneCount !== prevDoneRef.current) {
      prevDoneRef.current = doneCount;
      void fetchItems(queryRef.current, false, 0);
    }
  }, [doneCount, fetchItems]);

  // Refresh when the window regains focus
  useEffect(() => {
    const onFocus = () => {
      void fetchItems(queryRef.current, false, 0);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [fetchItems]);

  const handleDelete = async (item: MediaItem) => {
    const ok = window.confirm(`delete "${item.title}"? this removes the file from disk permanently.`);
    if (!ok) return;
    setDeletingId(item.id);
    try {
      await deleteMedia(item.id);
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      setTotal((t) => Math.max(0, t - 1));
      setTotalAll((t) => Math.max(0, t - 1));
    } catch {
      setError("failed to delete item. try again.");
    } finally {
      setDeletingId(null);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) setPendingFile(f);
  };

  const nearLimit = maxItems > 0 && totalAll >= Math.floor(maxItems * 0.85);
  const hasMore = items.length < total;

  return (
    <div
      className="page"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <div className="lib-head-row">
        <h1 className="page-title">library</h1>
        <div className="lib-head-right">
          <span className={`lib-quota${nearLimit ? " near-limit" : ""}`} title="saved items in local catalog">
            {maxItems > 0 ? `${totalAll} / ${maxItems} items` : `${totalAll} items`}
          </span>
          <button
            type="button"
            className="btn sm primary"
            onClick={() => fileInputRef.current?.click()}
            disabled={maxItems > 0 && totalAll >= maxItems}
          >
            + add video
          </button>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        style={{ display: "none" }}
        accept={ACCEPT_MEDIA}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) setPendingFile(f);
          e.target.value = "";
        }}
      />

      {dragOver && <div className="lib-drop-banner">drop file to validate &amp; add to library</div>}

      <div className="lib-toolbar">
        <div className="lib-search-wrap">
          <input
            type="search"
            className="input"
            placeholder="search titles, tags, notes, platforms..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="search library"
          />
        </div>
        {query && (
          <button type="button" className="btn" onClick={() => setQuery("")}>
            clear
          </button>
        )}
        <button type="button" className="btn" onClick={() => void fetchItems(debouncedQuery, false, 0)}>
          refresh
        </button>
      </div>

      {error && <div className="section lib-error">{error}</div>}

      {!loading && !error && items.length > 0 && debouncedQuery && (
        <div className="lib-count">
          showing {items.length} of {total} matching &ldquo;{debouncedQuery}&rdquo;
        </div>
      )}

      {loading && <div className="empty-state">loading library...</div>}

      {!loading && !error && items.length === 0 && (
        <div className="section">
          <div className="empty-state">
            {debouncedQuery ? (
              <>
                <p>no saved media matches &ldquo;{debouncedQuery}&rdquo;.</p>
                <div style={{ marginTop: 12 }}>
                  <button type="button" className="btn" onClick={() => setQuery("")}>
                    reset search
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>your library is empty. download from any link or add videos directly from your pc.</p>
                <div style={{ marginTop: 14, display: "flex", justifyContent: "center", gap: 8, flexWrap: "wrap" }}>
                  <button type="button" className="btn primary" onClick={() => fileInputRef.current?.click()}>
                    + add from pc
                  </button>
                  <a className="btn" href={hrefFor("/")}>
                    go to save
                  </a>
                  <a className="btn" href={hrefFor("/player")}>
                    open in player
                  </a>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {!loading && items.length > 0 && (
        <div className="lib-grid">
          {items.map((item) => {
            const pct =
              item.durationSec && item.durationSec > 0 && item.resumeSec > 3
                ? Math.min(100, Math.max(0, (item.resumeSec / item.durationSec) * 100))
                : 0;

            return (
              <article key={item.id} className="lib-card">
                <div className="lib-card-top">
                  <button
                    type="button"
                    className="lib-card-main"
                    onClick={() => navigate(`/player/${encodeURIComponent(item.id)}`)}
                  >
                    <MediaThumb item={item} />
                    <div className="lib-card-info">
                      <div className="lib-card-title">{item.title}</div>
                      <div className="lib-meta">
                        <span className="lib-badge">{item.platform}</span>
                        {item.wasRemuxed && <span className="lib-badge remuxed">remuxed</span>}
                        {isLowRes(item.width, item.height) && <span className="lib-badge lowres">low-res</span>}
                        {item.width && item.height && (
                          <span>
                            {item.width}×{item.height}
                          </span>
                        )}
                        {item.sizeBytes > 0 && <span>{formatBytes(item.sizeBytes)}</span>}
                        {item.createdAt && <span>{formatDate(item.createdAt)}</span>}
                      </div>
                      {item.tags.length > 0 && (
                        <div className="lib-tags">
                          {item.tags.slice(0, 6).map((t) => (
                            <span key={t} className="lib-tag">
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </button>

                  <div className="lib-actions">
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => navigate(`/player/${encodeURIComponent(item.id)}`)}
                    >
                      play
                    </button>
                    <button
                      type="button"
                      className="btn sm"
                      onClick={() => saveToDevice(mediaDownloadUrl(item.id), item.filename)}
                    >
                      save
                    </button>
                    {item.audioCodec ? (
                      <button
                        type="button"
                        className="btn sm"
                        title="extract clean voice clip or find matching ElevenLabs voice"
                        onClick={() => setVoiceTarget(item)}
                      >
                        voice
                      </button>
                    ) : null}
                    {item.width && item.height ? (
                      <button
                        type="button"
                        className={`btn sm${isLowRes(item.width, item.height) ? " accent" : ""}`}
                        title="upscale into a new, sharper copy"
                        onClick={() => setEnhancing(item)}
                      >
                        upscale
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn sm danger"
                      disabled={deletingId === item.id}
                      onClick={() => handleDelete(item)}
                    >
                      {deletingId === item.id ? "..." : "delete"}
                    </button>
                  </div>
                </div>

                {pct > 0 && (
                  <div className="lib-resume">
                    <div className="lib-resume-label">
                      <span>watched {Math.round(pct)}%</span>
                      <span>
                        {formatDuration(item.resumeSec)} / {formatDuration(item.durationSec)}
                      </span>
                    </div>
                    <div className="progress">
                      <div style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {!loading && hasMore && (
        <div className="lib-more-row">
          <button
            type="button"
            className="btn"
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void fetchItems(debouncedQuery, true, items.length);
            }}
          >
            {loadingMore ? "loading..." : `load more (${total - items.length} remaining)`}
          </button>
        </div>
      )}

      {enhancing && <EnhanceDialog media={enhancing} onClose={() => setEnhancing(null)} />}
      {voiceTarget && <VoiceMatchDialog media={voiceTarget} onClose={() => setVoiceTarget(null)} />}

      {pendingFile && (
        <LocalFileModal
          file={pendingFile}
          mode="import"
          maxUploadBytes={maxUploadBytes}
          libraryCount={totalAll}
          libraryMax={maxItems}
          defaultStripMetadata={false}
          onClose={() => setPendingFile(null)}
          onImported={(item) => {
            setItems((prev) => [item, ...prev.filter((x) => x.id !== item.id)]);
            setTotal((t) => t + 1);
            setTotalAll((t) => t + 1);
          }}
        />
      )}
    </div>
  );
}
