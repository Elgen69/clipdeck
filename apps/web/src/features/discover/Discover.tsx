import { useEffect, useMemo, useState } from "react";
import { SEARCH_SOURCES, type MediaItem, type SearchResult, type SearchSource } from "@vpd/shared";
import { IconExternal, IconPlay, IconRetry, IconSave } from "../../components/icons";
import { formatDuration, mediaThumbUrl } from "../../lib/api";
import { hrefFor } from "../../lib/router";
import { buildSeeds, mediaKey, type Seed } from "./seeds";
import { cachedShelf, loadShelf, retrySource, setTab, useSaveStatus, useSearchState, type Tab } from "./store";
import "./discover.css";

export const SOURCE_LABEL: Record<SearchSource, string> = {
  youtube: "youtube",
  tiktok: "tiktok",
  instagram: "instagram",
  dailymotion: "dailymotion",
  soundcloud: "soundcloud",
};

const views = (n: number | null) =>
  !n ? "" : n >= 1e9 ? `${(n / 1e9).toFixed(1)}B views` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M views` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K views` : `${n} views`;

export interface CardEnv {
  inLibrary: Map<string, MediaItem>;
  onSave(url: string): void;
}

export function ResultCard({ item, env }: { item: SearchResult; env: CardEnv }) {
  const status = useSaveStatus(item.url);
  const lib = env.inLibrary.get(mediaKey(item.url) ?? "");
  const [broken, setBroken] = useState(false);
  const meta = [item.uploader, views(item.views)].filter(Boolean).join(" · ");
  return (
    <article className={`rc${item.vertical ? " rc-v" : ""}`} data-src={item.source}>
      <div className="rc-thumb">
        {item.thumb && !broken ? (
          <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        ) : (
          <div className="rc-ph">
            <span>{item.title}</span>
          </div>
        )}
        <span className="rc-src">{SOURCE_LABEL[item.source]}</span>
        {item.durationSec ? <span className="rc-dur">{formatDuration(item.durationSec)}</span> : null}
        {lib && <span className="rc-lib">in library</span>}
      </div>
      <div className="rc-body">
        <h3 className="rc-title" title={item.title}>
          {item.title}
        </h3>
        {meta && <div className="rc-meta">{meta}</div>}
        <div className="rc-actions">
          {lib ? (
            <a className="rc-btn go" href={hrefFor(`/player/${lib.id}`)}>
              <IconPlay width={14} height={14} /> play
            </a>
          ) : (
            <button
              className={`rc-btn go${status?.state === "queued" ? " done" : ""}`}
              disabled={status?.state === "saving" || status?.state === "queued"}
              onClick={() => env.onSave(item.url)}
              title={status?.state === "error" ? status.message : "save with your current settings"}
            >
              {status?.state === "saving" ? (
                <span className="spinner sm" />
              ) : status?.state === "queued" ? (
                "in queue"
              ) : status?.state === "error" ? (
                <>
                  <IconRetry width={14} height={14} /> retry
                </>
              ) : (
                <>
                  <IconSave width={14} height={14} /> save
                </>
              )}
            </button>
          )}
          <a className="rc-btn icon" href={item.url} target="_blank" rel="noreferrer noopener" title={`open on ${item.source}`} aria-label="open on the site">
            <IconExternal width={14} height={14} />
          </a>
        </div>
        {status?.state === "error" && <div className="rc-err">{status.message}</div>}
      </div>
    </article>
  );
}

function LibraryCard({ item }: { item: MediaItem }) {
  const pct = item.durationSec ? Math.min(100, (item.resumeSec / item.durationSec) * 100) : 0;
  const vertical = (item.height ?? 0) > (item.width ?? 0);
  return (
    <a className={`rc rc-link${vertical ? " rc-v" : ""}`} href={hrefFor(`/player/${item.id}`)}>
      <div className="rc-thumb">
        <img src={mediaThumbUrl(item.id)} alt="" loading="lazy" />
        <span className="rc-play">
          <IconPlay width={22} height={22} />
        </span>
        {item.durationSec ? <span className="rc-dur">{formatDuration(item.durationSec - item.resumeSec)} left</span> : null}
        <div className="rc-progress">
          <div style={{ width: `${pct}%` }} />
        </div>
      </div>
      <div className="rc-body">
        <h3 className="rc-title" title={item.title}>
          {item.title}
        </h3>
        <div className="rc-meta">{item.platform}</div>
      </div>
    </a>
  );
}

const Skeletons = ({ n = 5 }: { n?: number }) => (
  <>
    {Array.from({ length: n }, (_, i) => (
      <div key={i} className="rc rc-skel" aria-hidden>
        <div className="rc-thumb" />
        <div className="rc-body">
          <div className="skel-line" />
          <div className="skel-line short" />
        </div>
      </div>
    ))}
  </>
);

export function SearchResults({ env }: { env: CardEnv }) {
  const s = useSearchState();
  const tabs: Tab[] = ["all", ...SEARCH_SOURCES];
  const total = SEARCH_SOURCES.reduce((n, src) => n + s.sources[src].items.length, 0);
  const loading = SEARCH_SOURCES.some((src) => s.sources[src].status === "loading");

  return (
    <section className="results" aria-label={`results for ${s.query}`}>
      <div className="tabs" role="tablist">
        {tabs.map((t) => {
          const st = t === "all" ? null : s.sources[t];
          return (
            <button key={t} role="tab" aria-selected={s.tab === t} className={`tab${s.tab === t ? " active" : ""}`} data-src={t} onClick={() => setTab(t)}>
              {t === "all" ? "all" : SOURCE_LABEL[t]}
              <span className="tab-count">
                {t === "all" ? (loading ? <span className="dot-pulse" /> : total) : st!.status === "loading" ? <span className="dot-pulse" /> : st!.status === "error" ? "!" : st!.items.length}
              </span>
            </button>
          );
        })}
      </div>

      {s.tab === "all" ? (
        SEARCH_SOURCES.map((src) => <SourceRow key={src} source={src} env={env} />)
      ) : (
        <SourceGrid source={s.tab} env={env} />
      )}
    </section>
  );
}

function SourceStatus({ source }: { source: SearchSource }) {
  const st = useSearchState().sources[source];
  if (st.status === "error")
    return (
      <div className="row-note err">
        {SOURCE_LABEL[source]} didn't answer: {st.error}
        <button className="btn sm" onClick={() => retrySource(source)}>
          <IconRetry width={13} height={13} /> retry
        </button>
      </div>
    );
  if (st.status === "done" && st.items.length === 0) return <div className="row-note">nothing on {SOURCE_LABEL[source]} for that.</div>;
  return null;
}

function SourceRow({ source, env }: { source: SearchSource; env: CardEnv }) {
  const st = useSearchState().sources[source];
  return (
    <div className="shelf" data-src={source}>
      <div className="shelf-head">
        <h2>
          <span className="src-dot" /> {SOURCE_LABEL[source]}
        </h2>
        {st.items.length > 8 && (
          <button className="shelf-more" onClick={() => setTab(source)}>
            see all {st.items.length} →
          </button>
        )}
      </div>
      <SourceStatus source={source} />
      {(st.status === "loading" || st.items.length > 0) && (
        <div className="shelf-track">{st.status === "loading" && st.items.length === 0 ? <Skeletons /> : st.items.slice(0, 8).map((i) => <ResultCard key={i.url} item={i} env={env} />)}</div>
      )}
    </div>
  );
}

function SourceGrid({ source, env }: { source: SearchSource; env: CardEnv }) {
  const st = useSearchState().sources[source];
  return (
    <div className="grid-wrap">
      <SourceStatus source={source} />
      <div className="result-grid">{st.status === "loading" ? <Skeletons n={8} /> : st.items.map((i) => <ResultCard key={i.url} item={i} env={env} />)}</div>
    </div>
  );
}

export function ForYou({ library, history, env }: { library: MediaItem[]; history: string[]; env: CardEnv }) {
  const seeds = useMemo(() => buildSeeds(library, history), [library, history]);
  const resume = useMemo(
    () =>
      library
        .filter((m) => m.durationSec && m.resumeSec > 3 && m.resumeSec < m.durationSec - 5)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, 10),
    [library],
  );

  if (!seeds.length && !resume.length)
    return (
      <div className="for-you-empty">
        <p>search for anything above, or paste a link. once you've saved a few things, picks based on your library show up here.</p>
      </div>
    );

  return (
    <section className="for-you" aria-label="for you">
      {resume.length > 0 && (
        <div className="shelf">
          <div className="shelf-head">
            <h2>keep watching</h2>
            <a className="shelf-more" href={hrefFor("/library")}>
              library →
            </a>
          </div>
          <div className="shelf-track">
            {resume.map((m) => (
              <LibraryCard key={m.id} item={m} />
            ))}
          </div>
        </div>
      )}
      {seeds.map((seed, i) => (
        <SeedShelf key={seed.id} seed={seed} env={env} delayMs={i * 350} />
      ))}
    </section>
  );
}

function SeedShelf({ seed, env, delayMs }: { seed: Seed; env: CardEnv; delayMs: number }) {
  const [items, setItems] = useState<SearchResult[] | null>(() => cachedShelf(seed));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (items) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      loadShelf(seed, ac.signal)
        .then(setItems)
        .catch((err: Error) => err.name !== "AbortError" && setFailed(true));
    }, delayMs);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [seed, items, delayMs]);

  const fresh = items?.filter((i) => !env.inLibrary.has(mediaKey(i.url) ?? "")) ?? null;
  if (failed || (fresh && fresh.length === 0)) return null;

  return (
    <div className="shelf" data-src={seed.source}>
      <div className="shelf-head">
        <h2>
          <span className="src-dot" /> {seed.label}
        </h2>
        <span className="shelf-sub">{SOURCE_LABEL[seed.source]}</span>
      </div>
      <div className="shelf-track">{fresh ? fresh.slice(0, 10).map((i) => <ResultCard key={i.url} item={i} env={env} />) : <Skeletons />}</div>
    </div>
  );
}
