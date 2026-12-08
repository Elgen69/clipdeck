import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SEARCH_SOURCES, type PickerResponse, type SearchResult } from "@vpd/shared";
import { IconClose, IconExternal, IconMute, IconPlay, IconRetry, IconSave, IconVolume } from "../../components/icons";
import { formatDuration, preparePreview, previewUrl } from "../../lib/api";
import { hrefFor, navigate } from "../../lib/router";
import { useSettings } from "../../lib/settings";
import { useQueue } from "../queue/QueueContext";
import { SOURCE_LABEL } from "./Discover";
import { useLibrary } from "./library";
import { buildSeeds, libraryIndex, mediaKey } from "./seeds";
import { loadShelf, saveResult, searchHistory, useSaveStatus, useSearchState } from "./store";
import "./feed.css";

interface FeedItem extends SearchResult {
  reason: string;
}

const POS_KEY = "vpd_feed_pos_v1";
const MUTE_KEY = "vpd_feed_muted";

function interleave(lists: FeedItem[][]): FeedItem[] {
  const out: FeedItem[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]);
  return out;
}

export default function FeedPage({ mode }: { mode: string | null }) {
  const fromSearch = mode === "search";
  const library = useLibrary();
  const search = useSearchState();
  const inLibrary = useMemo(() => libraryIndex(library), [library]);
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState(0);
  const [muted, setMuted] = useState(() => localStorage.getItem(MUTE_KEY) === "1");
  const [picker, setPicker] = useState<PickerResponse | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const seenKeys = useRef(new Set<string>());

  const add = useCallback(
    (batch: FeedItem[]) => {
      const fresh = batch.filter((i) => {
        const k = mediaKey(i.url) ?? i.url;
        if (seenKeys.current.has(k) || inLibrary.has(k)) return false;
        seenKeys.current.add(k);
        return true;
      });
      if (fresh.length) setItems((cur) => [...cur, ...fresh]);
    },
    [inLibrary],
  );

  const libraryReady = library.length > 0;
  useEffect(() => {
    seenKeys.current = new Set();
    setItems([]);
    setLoading(true);
    if (fromSearch) {
      const lists = SEARCH_SOURCES.map((s) => search.sources[s].items.map((i) => ({ ...i, reason: `search: “${search.query}”` })));
      add(interleave(lists));
      setLoading(false);
      return;
    }
    const seeds = buildSeeds(library, searchHistory(), 8);
    if (!seeds.length) {
      setLoading(false);
      return;
    }
    const ac = new AbortController();
    const label = (r: SearchResult, reason: string): FeedItem => ({ ...r, reason });
    loadShelf(seeds[0], ac.signal)
      .then((first) => add(first.map((r) => label(r, seeds[0].label))))
      .catch(() => {})
      .finally(() => setLoading(false));
    Promise.allSettled(seeds.slice(1).map((s) => loadShelf(s, ac.signal).then((rs) => rs.map((r) => label(r, s.label))))).then((res) => {
      if (!ac.signal.aborted) add(interleave(res.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))));
    });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromSearch, libraryReady]);

  useEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i));
      },
      { root, threshold: 0.6 },
    );
    root.querySelectorAll(".slide").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [items.length]);

  useEffect(() => {
    for (const i of [active + 1, active + 2]) if (items[i]) preparePreview(items[i].url);
    if (items[active]) localStorage.setItem(POS_KEY, items[active].url);
  }, [active, items]);

  const go = useCallback((delta: number) => {
    const root = scroller.current;
    if (!root) return;
    root.scrollBy({ top: delta * root.clientHeight, behavior: "smooth" });
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      localStorage.setItem(MUTE_KEY, m ? "0" : "1");
      return !m;
    });
  }, []);

  const forceMuted = useCallback(() => setMuted(true), []);

  const settings = useSettings();
  const { track } = useQueue();
  const save = useCallback((url: string) => saveResult(url, settings, track, setPicker), [settings, track]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      const cur = items[active];
      if (e.key === "ArrowDown" || e.key === "j") (e.preventDefault(), go(1));
      else if (e.key === "ArrowUp" || e.key === "k") (e.preventDefault(), go(-1));
      else if (e.key === "m") toggleMute();
      else if (e.key === "s" && cur) save(cur.url);
      else if (e.key === "o" && cur) window.open(cur.url, "_blank", "noopener,noreferrer");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, active, go, toggleMute, save]);

  return (
    <div className="feed-page">
      <header className="feed-top">
        <div className="feed-tabs">
          <a className={!fromSearch ? "active" : ""} href={hrefFor("/feed")}>
            for you
          </a>
          <a className={fromSearch ? "active" : ""} href={hrefFor("/feed/search")} aria-disabled={!search.query}>
            {search.query ? `“${search.query.length > 18 ? search.query.slice(0, 17) + "…" : search.query}”` : "search"}
          </a>
        </div>
        <span className="feed-incognito" title="clips are fetched by this app's server, not your browser, so your own accounts never see them">
          <span className="dot" /> no account · your feeds stay untouched
        </span>
      </header>

      <div className="feed-scroller" ref={scroller}>
        {items.map((item, i) => (
          <Slide
            key={item.url}
            i={i}
            item={item}
            active={i === active}
            near={Math.abs(i - active) <= 1}
            muted={muted}
            onMute={toggleMute}
            onForceMuted={forceMuted}
            onSave={save}
            onNext={() => go(1)}
          />
        ))}
        {!items.length && (
          <div className="slide slide-empty">
            {loading ? (
              <div className="feed-loading">
                <span className="spinner" />
                building your feed from your library…
              </div>
            ) : (
              <div className="feed-loading">
                <p>{fromSearch ? "search for something on the home page first." : "nothing to build a feed from yet. save a few videos, or search on the home page."}</p>
                <button className="btn primary" onClick={() => navigate("/")}>
                  go to home
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="feed-keys" aria-hidden>
        <kbd>↑</kbd>
        <kbd>↓</kbd> move · <kbd>m</kbd> sound · <kbd>s</kbd> save · <kbd>o</kbd> open
      </div>

      {picker && (
        <div className="dialog-backdrop" >
          <div className="dialog" role="dialog" aria-label="playlist">
            <div className="dialog-head">
              <h2>this link is a playlist</h2>
              <button className="btn sm icon" onClick={() => setPicker(null)} aria-label="close">
                <IconClose width={15} height={15} />
              </button>
            </div>
            <p className="muted">open it on the home page to pick which items to save.</p>
          </div>
        </div>
      )}
    </div>
  );
}

function Slide({
  i,
  item,
  active,
  near,
  muted,
  onMute,
  onForceMuted,
  onSave,
  onNext,
}: {
  i: number;
  item: FeedItem;
  active: boolean;
  near: boolean;
  muted: boolean;
  onMute(): void;
  onForceMuted(): void;
  onSave(url: string): void;
  onNext(): void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<"loading" | "playing" | "paused" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [time, setTime] = useState(0);
  const status = useSaveStatus(item.url);

  useEffect(() => {
    if (!active) {
      setState("loading");
      setTime(0);
    }
  }, [active]);

  useEffect(() => {
    const v = video.current;
    if (!v || !active) return;
    v.muted = muted;
    v.play().catch(() => {
      v.muted = true;
      onForceMuted();
      v.play().catch(() => setState("paused"));
    });
  }, [active, attempt, muted, onForceMuted]);

  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const pct = item.durationSec ? Math.min(100, (time / item.durationSec) * 100) : 0;

  return (
    <section className={`slide${item.vertical ? " is-vertical" : ""}`} data-i={i} data-src={item.source}>
      {item.thumb && <div className="slide-bg" style={{ backgroundImage: `url("${item.thumb}")` }} aria-hidden />}
      <div className="slide-stage" onClick={togglePlay}>
        {item.thumb && state !== "playing" && <img className="slide-poster" src={item.thumb} alt="" referrerPolicy="no-referrer" />}
        {active && (
          <video
            key={attempt}
            ref={video}
            className="slide-video"
            src={previewUrl(item.url)}
            playsInline
            autoPlay
            muted={muted}
            onPlaying={() => setState("playing")}
            onPause={() => setState((s) => (s === "error" ? s : "paused"))}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onEnded={() => setAttempt((a) => a + 1) }
            onError={() => setState("error")}
          />
        )}
        {active && state === "loading" && (
          <div className="slide-overlay">
            <span className="spinner" />
            <span>fetching privately…</span>
          </div>
        )}
        {active && state === "paused" && (
          <div className="slide-overlay big">
            <IconPlay width={42} height={42} />
          </div>
        )}
        {active && state === "error" && (
          <div className="slide-overlay">
            <span>no preview for this one (private, paywalled, or the site refused).</span>
            <div className="slide-err-actions">
              <button
                className="btn sm"
                onClick={(e) => {
                  e.stopPropagation();
                  setState("loading");
                  setAttempt((a) => a + 1);
                }}
              >
                <IconRetry width={13} height={13} /> retry
              </button>
              <button
                className="btn sm primary"
                onClick={(e) => {
                  e.stopPropagation();
                  onNext();
                }}
              >
                skip
              </button>
            </div>
          </div>
        )}
        {!near && !item.thumb && <div className="slide-overlay muted">{item.title}</div>}
      </div>

      <div className="slide-info">
        <div className="slide-reason">{item.reason}</div>
        <div className="slide-who">
          <span className="src-pill">{SOURCE_LABEL[item.source]}</span>
          {item.uploader && <b>@{item.uploader.replace(/^@/, "")}</b>}
          {item.durationSec ? <span className="muted">{formatDuration(item.durationSec)}</span> : null}
        </div>
        <p className="slide-title">{item.title}</p>
      </div>

      <div className="slide-rail">
        <button
          className={`rail-btn save${status?.state === "queued" ? " done" : ""}`}
          onClick={() => onSave(item.url)}
          disabled={status?.state === "saving" || status?.state === "queued"}
          title={status?.state === "error" ? status.message : "save (s)"}
        >
          {status?.state === "saving" ? <span className="spinner sm" /> : <IconSave width={22} height={22} />}
          <span>{status?.state === "queued" ? "queued" : status?.state === "error" ? "retry" : "save"}</span>
        </button>
        <button
          className={`rail-btn sound${muted ? " is-muted" : " is-on"}`}
          onClick={onMute}
          aria-pressed={!muted}
          title={muted ? "unmute (m)" : "mute (m)"}
        >
          {muted ? <IconMute width={22} height={22} /> : <IconVolume width={22} height={22} />}
          <span>{muted ? "muted" : "sound"}</span>
        </button>
        <a
          className="rail-btn"
          href={item.url}
          target="_blank"
          rel="noreferrer noopener"
          title="opens the site in your browser: if you're signed in there, that account WILL see this view"
        >
          <IconExternal width={22} height={22} />
          <span>open</span>
        </a>
      </div>

      {active && pct > 0 && (
        <div className="slide-progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      )}
    </section>
  );
}
