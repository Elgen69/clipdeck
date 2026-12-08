import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, FEATURED_SERVICES, looksLikeUrl, type DownloadMode, type PickerResponse } from "@vpd/shared";
import { IconArrowRight, IconClipboard, IconClose, IconLink, IconMusic, IconMute, IconPlay, IconSearch, IconWand, Logo } from "../../components/icons";
import { requestMedia, startTunnelJob } from "../../lib/api";
import { hrefFor } from "../../lib/router";
import { buildRequest, updateSettings, useSettings } from "../../lib/settings";
import { ForYou, SearchResults, type CardEnv } from "../discover/Discover";
import { useLibrary } from "../discover/library";
import { libraryIndex, suggestedQueries } from "../discover/seeds";
import { clearSearch, runSearch, saveResult, searchHistory, useSearchState } from "../discover/store";
import { tunnelIdFromUrl, useQueue } from "../queue/QueueContext";
import "./downloader.css";

const MODES: { mode: DownloadMode; label: string; icon: ReactNode; hint: string }[] = [
  { mode: "auto", label: "video", icon: <IconWand width={16} height={16} />, hint: "video with audio" },
  { mode: "audio", label: "audio", icon: <IconMusic width={16} height={16} />, hint: "audio only" },
  { mode: "mute", label: "mute", icon: <IconMute width={16} height={16} />, hint: "video without audio" },
];

export default function SavePage() {
  const settings = useSettings();
  const { track } = useQueue();
  const search = useSearchState();
  const library = useLibrary();
  const [text, setText] = useState(search.query);
  const [busy, setBusy] = useState(false);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerResponse | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isLink = looksLikeUrl(text);
  const hasResults = Boolean(search.query);
  const inLibrary = useMemo(() => libraryIndex(library), [library]);
  const history = searchHistory();
  const chips = useMemo(() => suggestedQueries(library, history), [library, history]);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || (e.target as HTMLElement)?.closest("input, textarea, select")) return;
      e.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onSave = useCallback((url: string) => saveResult(url, settings, track, setPicker), [settings, track]);
  const env: CardEnv = useMemo(() => ({ inLibrary, onSave }), [inLibrary, onSave]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setError(null);
    if (!looksLikeUrl(value)) {
      runSearch(value);
      inputRef.current?.blur();
      return;
    }
    setBusy(true);
    const link = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    const res = await requestMedia(buildRequest(link, settings));
    setBusy(false);
    if (res.status === "tunnel" || res.status === "redirect") {
      const id = tunnelIdFromUrl(res.url);
      if (id) track(id);
      setText("");
    } else if (res.status === "picker") {
      setPicker(res);
    } else if (res.status === "error") {
      setError(errorMessage(res.error.code));
    } else {
      setError("this instance returned a response type the app can't handle yet.");
    }
  }

  async function paste() {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (clip) setText(clip);
      inputRef.current?.focus();
    } catch {
      setError("clipboard access was blocked. paste with ctrl+v instead.");
    }
  }

  function clear() {
    setText("");
    setError(null);
    clearSearch();
    inputRef.current?.focus();
  }

  function trySearch(q: string) {
    setText(q);
    runSearch(q);
  }

  return (
    <div className={`home${hasResults ? " has-results" : ""}`}>
      <div className="home-glow" aria-hidden />

      <div className="home-head">
        <a className="home-brand" href={hrefFor("/")} onClick={clear} aria-label="clipdeck home">
          <Logo width={hasResults ? 40 : 76} height={hasResults ? 40 : 76} className="home-logo" />
          {!hasResults && (
            <h1>
              find it. <em>keep it.</em>
            </h1>
          )}
        </a>
        {!hasResults && <p className="home-tag">paste a link to save it, or search youtube, tiktok, instagram and more at once. no accounts involved.</p>}

        <form className={`omni${busy ? " busy" : ""}${isLink ? " is-link" : ""}`} onSubmit={submit} role="search">
          <span className="omni-icon" aria-hidden>
            {isLink ? <IconLink width={18} height={18} /> : <IconSearch width={18} height={18} />}
          </span>
          <input
            ref={inputRef}
            className="omni-input"
            type="text"
            inputMode="search"
            enterKeyHint={isLink ? "go" : "search"}
            autoComplete="off"
            spellCheck={false}
            placeholder="search anything, or paste a link"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="search or paste a link"
          />
          {text && !busy && (
            <button type="button" className="omni-clear" onClick={clear} aria-label="clear">
              <IconClose width={14} height={14} />
            </button>
          )}
          {!text && (
            <button type="button" className="omni-paste" onClick={paste} title="paste from clipboard">
              <IconClipboard width={15} height={15} /> paste
            </button>
          )}
          <button type="submit" className="omni-go" disabled={!text.trim() || busy} aria-label={isLink ? "save this link" : "search"}>
            {busy ? <span className="spinner" /> : isLink ? <>save <IconArrowRight width={17} height={17} /></> : <IconSearch width={18} height={18} />}
          </button>
        </form>

        <div className="home-row">
          <div className="seg" role="radiogroup" aria-label="what to save">
            {MODES.map((m) => (
              <button
                key={m.mode}
                role="radio"
                aria-checked={settings.downloadMode === m.mode}
                title={m.hint}
                className={`seg-btn${settings.downloadMode === m.mode ? " active" : ""}`}
                onClick={() => updateSettings({ downloadMode: m.mode })}
              >
                {m.icon}
                {m.label}
              </button>
            ))}
          </div>
          <a className="feed-cta" href={hrefFor(hasResults ? "/feed/search" : "/feed")}>
            <IconPlay width={14} height={14} /> {hasResults ? "watch results as a feed" : "open your feed"}
          </a>
          <div className="services-anchor">
            <button className="ghost-btn" onClick={() => setServicesOpen((o) => !o)} aria-expanded={servicesOpen}>
              {servicesOpen ? "close" : "1000+ sites"}
            </button>
            {servicesOpen && (
              <div className="services-popover">
                <div className="chips">
                  {FEATURED_SERVICES.map((s) => (
                    <span key={s} className="service-chip">
                      {s}
                    </span>
                  ))}
                  <span className="service-chip more">+ 1000s more via yt-dlp</span>
                </div>
                <p className="services-note">
                  listing a site only means the downloader is technically able to read it. it doesn't mean the site endorses or is
                  connected to this app.
                </p>
              </div>
            )}
          </div>
        </div>

        {!hasResults && chips.length > 0 && (
          <div className="try-row">
            <span className="try-label">try</span>
            {chips.map((q) => (
              <button key={q} className="try-chip" onClick={() => trySearch(q)}>
                {q}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div className="save-error" role="alert">
            <span>{error}</span>
            <button className="btn sm icon" onClick={() => setError(null)} aria-label="dismiss">
              <IconClose width={14} height={14} />
            </button>
          </div>
        )}
      </div>

      <div className="home-body">{hasResults ? <SearchResults env={env} /> : <ForYou library={library} history={history} env={env} />}</div>

      <footer className="save-footer">
        by continuing, you agree to the <a href={hrefFor("/about/terms")}>terms and ethics of use</a>
      </footer>

      {picker && <PickerDialog picker={picker} onClose={() => setPicker(null)} onPick={track} />}
    </div>
  );
}

function PickerDialog({ picker, onClose, onPick }: { picker: PickerResponse; onClose(): void; onPick(id: string): void }) {
  const [started, setStarted] = useState<Set<string>>(new Set());

  async function start(url: string) {
    const id = tunnelIdFromUrl(url);
    if (!id || started.has(id)) return;
    setStarted((s) => new Set(s).add(id));
    try {
      await startTunnelJob(id);
      onPick(id);
    } catch {
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" >
      <div className="dialog picker" role="dialog" aria-label="pick items">
        <div className="dialog-head">
          <h2>pick what to save</h2>
          <span className="muted">{picker.picker.length} items</span>
          <button className="btn sm" onClick={() => picker.picker.forEach((p) => start(p.url))}>
            save all
          </button>
          <button className="btn sm icon" onClick={onClose} aria-label="close">
            <IconClose width={15} height={15} />
          </button>
        </div>
        <div className="picker-grid">
          {picker.picker.map((item) => {
            const id = tunnelIdFromUrl(item.url) ?? item.url;
            const done = started.has(id);
            return (
              <button key={item.url} className={`picker-item${done ? " started" : ""}`} onClick={() => start(item.url)}>
                <div className="picker-thumb">{item.thumb ? <img src={item.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span>{item.type}</span>}</div>
                <div className="picker-title">{item.title ?? item.type}</div>
                <div className="picker-state">{done ? "added to queue" : "save"}</div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
