import { useEffect, useState } from "react";
import { formatDuration, requestMedia } from "../../lib/api";
import { navigate } from "../../lib/router";
import { buildRequest, useSettings } from "../../lib/settings";
import { tunnelIdFromUrl, useQueue } from "../queue/QueueContext";
import {
  formatViews,
  getSuggestionsForMedia,
  type SuggestionContext,
  type SuggestionItem,
} from "./suggestionsEngine";
import "./suggestions.css";

interface Props {
  context: SuggestionContext;
  visible: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function SuggestionRail({ context, visible, onClose, onNotify }: Props) {
  const settings = useSettings();
  const { track } = useQueue();
  const [items, setItems] = useState<SuggestionItem[]>([]);
  const [queuedIds, setQueuedIds] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    const ctrl = new AbortController();
    getSuggestionsForMedia(context, ctrl.signal)
      .then((list) => {
        if (!ctrl.signal.aborted) setItems(list);
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [
    visible,
    context.title,
    context.platform,
    context.sourceUrl,
    context.extractorId,
    context.uploader,
    context.filename,
    context.currentMediaId,
  ]);

  if (!visible || items.length === 0) return null;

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

  return (
    <aside className="suggest-rail" aria-label="suggested media">
      <div className="suggest-rail-head">
        <span>up next · {items.length}</span>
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

      <div className="suggest-list">
        {items.map((item) => {
          const isQueued = queuedIds.has(item.id);
          const isBusy = busyId === item.id;
          const tagClass =
            item.reason === "in library"
              ? "suggest-tag lib"
              : item.reason === "next part" || item.reason === "popular"
                ? "suggest-tag accent"
                : "suggest-tag";

          return (
            <div key={item.id} className="suggest-card">
              <div className="suggest-thumb">
                {item.thumb ? (
                  <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" />
                ) : (
                  <span>{item.platform.slice(0, 6)}</span>
                )}
                {item.durationSec !== null && <span className="suggest-dur">{formatDuration(item.durationSec)}</span>}
              </div>

              <div className="suggest-body">
                <div className="suggest-title" title={item.title}>
                  {item.title}
                </div>
                <div className="suggest-meta">
                  <span className={tagClass}>{item.reason}</span>
                  {item.views ? <span>{formatViews(item.views)}</span> : item.uploader ? <span>{item.uploader}</span> : null}
                </div>
                <div className="suggest-actions">
                  {item.libraryMediaId ? (
                    <button
                      type="button"
                      className="suggest-act-btn primary"
                      onClick={(e) => {
                        e.currentTarget.blur();
                        navigate(`/player/${encodeURIComponent(item.libraryMediaId!)}`);
                      }}
                    >
                      play now
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`suggest-act-btn ${isQueued ? "done" : "primary"}`}
                      disabled={isBusy || isQueued}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        void handleSave(item);
                      }}
                    >
                      {isQueued ? "queued ✓" : isBusy ? "adding..." : "save"}
                    </button>
                  )}
                  {item.url && (
                    <a
                      className="suggest-act-btn"
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      style={{ textDecoration: "none" }}
                    >
                      source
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
