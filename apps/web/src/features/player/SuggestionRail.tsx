import { useEffect, useState, type FormEvent } from "react";
import { formatDuration, requestMedia } from "../../lib/api";
import { buildRequest, useSettings } from "../../lib/settings";
import { tunnelIdFromUrl, useQueue } from "../queue/QueueContext";
import {
  formatViews,
  getSuggestionsPage,
  type SuggestionContext,
  type SuggestionItem,
  type SuggestionScope,
} from "./suggestionsEngine";
import "./suggestions.css";

interface Props {
  context: SuggestionContext;
  visible: boolean;
  loadingUrl: string | null;
  activeUrl: string | null;
  activeMediaId: string | null;
  nextPageSeq?: number;
  onPlayItem: (item: SuggestionItem) => void;
  onItemsChange?: (items: SuggestionItem[], meta: { page: number; hasMore: boolean }) => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

const SCOPES: { id: SuggestionScope; label: string; hint: string }[] = [
  { id: "smart", label: "for this", hint: "same channel + anonymous platform up-next algorithm" },
  { id: "channel", label: "channel", hint: "more videos & shorts from this exact creator" },
  { id: "all", label: "all sites", hint: "cross-platform matches (youtube, tiktok, instagram, dailymotion)" },
];

export function SuggestionRail({
  context,
  visible,
  loadingUrl,
  activeUrl,
  activeMediaId,
  nextPageSeq = 0,
  onPlayItem,
  onItemsChange,
  onClose,
  onNotify,
}: Props) {
  const settings = useSettings();
  const { track } = useQueue();
  const [items, setItems] = useState<SuggestionItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [scope, setScope] = useState<SuggestionScope>("smart");
  const [resolvedChannel, setResolvedChannel] = useState<string | null>(context.uploader ?? null);
  const [fetching, setFetching] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [draftQuery, setDraftQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [queuedIds, setQueuedIds] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!activeQuery) setPage(1);
  }, [context.sourceUrl, context.currentMediaId, context.extractorId, context.title, activeQuery]);

  useEffect(() => {
    if (nextPageSeq > 0) setPage((p) => p + 1);
  }, [nextPageSeq]);

  useEffect(() => {
    if (!visible) return;
    const ctrl = new AbortController();
    setFetching(true);
    getSuggestionsPage(context, { page, query: activeQuery, scope, signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        setItems(res.items);
        setHasMore(res.hasMore);
        setResolvedChannel(res.resolvedChannel);
        onItemsChange?.(res.items, { page: res.page, hasMore: res.hasMore });
      })
      .catch(() => {})
      .finally(() => {
        if (!ctrl.signal.aborted) setFetching(false);
      });
    return () => ctrl.abort();
  }, [
    visible,
    page,
    scope,
    activeQuery,
    context.title,
    context.platform,
    context.sourceUrl,
    context.extractorId,
    context.uploader,
    context.filename,
    context.currentMediaId,
    context.durationSec,
    context.vertical,
    onItemsChange,
  ]);

  if (!visible) return null;

  const handleSave = async (item: SuggestionItem) => {
    if (!item.url || busyId === item.id || queuedIds.has(item.id)) return;
    setBusyId(item.id);
    try {
      const res = await requestMedia(buildRequest(item.url, settings));
      if (res.status === "tunnel" || res.status === "redirect") {
        const tid = tunnelIdFromUrl(res.url);
        if (tid) track(tid);
        setQueuedIds((prev) => new Set(prev).add(item.id));
        onNotify(`queued: ${item.title.slice(0, 26)}`);
      } else if (res.status === "error") {
        onNotify(`failed: ${res.error.code}`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const submitQuery = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = draftQuery.trim();
    setPage(1);
    setActiveQuery(cleaned);
    if (!cleaned) setSearchOpen(false);
  };

  const clearQuery = () => {
    setDraftQuery("");
    setActiveQuery("");
    setPage(1);
    setSearchOpen(false);
  };

  return (
    <aside className="suggest-rail" aria-label="suggested media">
      <div className="suggest-rail-head">
        <span>
          {activeQuery ? `samples · ${items.length}` : `up next · ${items.length}`}
          {page > 1 ? ` · p${page}` : ""}
        </span>
        <button
          type="button"
          className="vsc-btn"
          title="previous 8 samples"
          disabled={page <= 1 || fetching}
          onClick={(e) => {
            e.currentTarget.blur();
            setPage((p) => Math.max(1, p - 1));
          }}
        >
          ‹
        </button>
        <button
          type="button"
          className="vsc-btn"
          title="next 8 samples"
          disabled={!hasMore || fetching}
          onClick={(e) => {
            e.currentTarget.blur();
            setPage((p) => p + 1);
          }}
        >
          ›
        </button>
        <button
          type="button"
          className={`vsc-btn ${searchOpen || activeQuery ? "active" : ""}`}
          title="query another set of 8 playable samples"
          onClick={(e) => {
            e.currentTarget.blur();
            setSearchOpen((o) => !o);
          }}
        >
          ⌕
        </button>
        <button
          type="button"
          className="vsc-btn"
          title="hide floating cards (G)"
          onClick={(e) => {
            e.currentTarget.blur();
            onClose();
          }}
        >
          ×
        </button>
      </div>

      <div className="suggest-scopes" role="tablist" aria-label="suggestion mode">
        {SCOPES.map((s) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={scope === s.id && !activeQuery}
            className={`suggest-scope-btn ${scope === s.id && !activeQuery ? "active" : ""}`}
            title={s.id === "channel" && resolvedChannel ? `more from ${resolvedChannel}` : s.hint}
            onClick={(e) => {
              e.currentTarget.blur();
              setActiveQuery("");
              setScope(s.id);
              setPage(1);
            }}
          >
            {s.id === "channel" && resolvedChannel
              ? resolvedChannel.length > 13
                ? `${resolvedChannel.slice(0, 12)}…`
                : resolvedChannel
              : s.label}
          </button>
        ))}
      </div>

      {searchOpen && (
        <form className="suggest-query-bar" onSubmit={submitQuery}>
          <input
            type="text"
            className="suggest-query-input"
            placeholder="query 8 ad-free samples..."
            value={draftQuery}
            onChange={(e) => setDraftQuery(e.target.value)}
            autoFocus
          />
          <button type="submit" className="vsc-btn active" title="search samples">
            go
          </button>
          {(activeQuery || draftQuery) && (
            <button
              type="button"
              className="vsc-btn"
              title="back to related"
              onClick={clearQuery}
            >
              ↺
            </button>
          )}
        </form>
      )}

      <div className={`suggest-list ${fetching ? "is-loading" : ""}`}>
        {fetching && items.length === 0 && (
          <div className="suggest-empty">finding matching videos…</div>
        )}
        {!fetching && items.length === 0 && (
          <div className="suggest-empty">
            {scope === "channel"
              ? "no more uploads found for this creator — try 'for this' or 'all sites'"
              : "no matches yet — try 'all sites' or query ⌕"}
          </div>
        )}
        {items.map((item) => {
          const isQueued = queuedIds.has(item.id);
          const isBusy = busyId === item.id;
          const isResolving = Boolean(loadingUrl && item.url && loadingUrl === item.url);
          const isPlaying =
            Boolean(activeMediaId && item.libraryMediaId === activeMediaId) ||
            Boolean(activeUrl && item.url && activeUrl === item.url);

          const tagClass =
            item.reason === "in library"
              ? "suggest-tag lib"
              : item.reason === "same channel"
                ? "suggest-tag chan"
                : item.reason === "next part" || item.reason === "up next" || item.reason === "popular"
                  ? "suggest-tag accent"
                  : "suggest-tag";

          return (
            <div
              key={item.id}
              className={`suggest-card ${isPlaying ? "is-playing" : ""} ${isResolving ? "is-resolving" : ""}`}
              onClick={() => {
                if (!isResolving) onPlayItem(item);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  if (!isResolving) onPlayItem(item);
                }
              }}
            >
              <div className="suggest-thumb">
                {item.thumb ? (
                  <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />
                ) : (
                  <span>{item.platform.slice(0, 6)}</span>
                )}
                <span className="suggest-play-badge" aria-hidden="true">
                  {isResolving ? "…" : isPlaying ? "❚❚" : "▶"}
                </span>
                {item.durationSec !== null && <span className="suggest-dur">{formatDuration(item.durationSec)}</span>}
              </div>

              <div className="suggest-body">
                <div className="suggest-title" title={item.title}>
                  {item.title}
                </div>
                <div className="suggest-meta">
                  <span className={tagClass}>{isPlaying ? "playing" : item.reason}</span>
                  {item.platform !== context.platform && item.reason !== "in library" && (
                    <span className="suggest-plat">{item.platform}</span>
                  )}
                  {item.uploader ? (
                    <span className="suggest-uploader" title={item.uploader}>
                      {item.uploader}
                    </span>
                  ) : item.views ? (
                    <span>{formatViews(item.views)}</span>
                  ) : null}
                </div>
                <div className="suggest-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className="suggest-act-btn primary"
                    disabled={isResolving}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onPlayItem(item);
                    }}
                  >
                    {isResolving ? "loading..." : isPlaying ? "playing" : "play"}
                  </button>
                  {!item.libraryMediaId && item.url && (
                    <button
                      type="button"
                      className={`suggest-act-btn ${isQueued ? "done" : ""}`}
                      disabled={isBusy || isQueued}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        void handleSave(item);
                      }}
                    >
                      {isQueued ? "saved ✓" : isBusy ? "..." : "save"}
                    </button>
                  )}
                  {item.url && (
                    <a
                      className="suggest-act-btn"
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      title="open original page"
                      style={{ textDecoration: "none" }}
                    >
                      ↗
                    </a>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
