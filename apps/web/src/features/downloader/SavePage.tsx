import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, FEATURED_SERVICES, type DownloadMode, type PickerResponse } from "@vpd/shared";
import { IconArrowRight, IconClipboard, IconClose, IconLink, IconMusic, IconMute, IconPlus, IconWand, Logo } from "../../components/icons";
import { requestMedia, startTunnelJob } from "../../lib/api";
import { hrefFor } from "../../lib/router";
import { buildRequest, updateSettings, useSettings } from "../../lib/settings";
import { tunnelIdFromUrl, useQueue } from "../queue/QueueContext";
import "./downloader.css";

const MODES: { mode: DownloadMode; label: string; icon: ReactNode; hint: string }[] = [
  { mode: "auto", label: "auto", icon: <IconWand width={17} height={17} />, hint: "video with audio" },
  { mode: "audio", label: "audio", icon: <IconMusic width={17} height={17} />, hint: "audio only" },
  { mode: "mute", label: "mute", icon: <IconMute width={17} height={17} />, hint: "video without audio" },
];

export default function SavePage() {
  const settings = useSettings();
  const { track } = useQueue();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [servicesOpen, setServicesOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picker, setPicker] = useState<PickerResponse | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const link = url.trim();
    if (!link || busy) return;
    setBusy(true);
    setError(null);
    const res = await requestMedia(buildRequest(link, settings));
    setBusy(false);
    if (res.status === "tunnel" || res.status === "redirect") {
      const id = tunnelIdFromUrl(res.url);
      if (id) track(id);
      setUrl("");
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
      const text = (await navigator.clipboard.readText()).trim();
      if (text) setUrl(text);
      inputRef.current?.focus();
    } catch {
      setError("clipboard access was blocked. paste with ctrl+v instead.");
    }
  }

  return (
    <div className="save-page">
      <div className="services-anchor">
        <button className="services-toggle" onClick={() => setServicesOpen((o) => !o)} aria-expanded={servicesOpen}>
          <span className={`services-icon${servicesOpen ? " open" : ""}`}>{servicesOpen ? <IconClose width={14} height={14} /> : <IconPlus width={14} height={14} />}</span>
          supported services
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

      <div className="save-center">
        <div className="save-logo" aria-hidden>
          <Logo width={84} height={84} />
        </div>

        <form className={`omnibox${busy ? " busy" : ""}`} onSubmit={submit}>
          <span className="omnibox-icon">
            <IconLink width={17} height={17} />
          </span>
          <input
            ref={inputRef}
            className="omnibox-input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="paste the link here"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            aria-label="link input"
          />
          {url && !busy && (
            <button type="button" className="omnibox-clear" onClick={() => setUrl("")} aria-label="clear">
              <IconClose width={14} height={14} />
            </button>
          )}
          <button type="submit" className="omnibox-go" disabled={!url.trim() || busy} aria-label="download">
            {busy ? <span className="spinner" /> : <IconArrowRight width={20} height={20} />}
          </button>
        </form>

        <div className="save-row">
          <div className="mode-switch" role="radiogroup" aria-label="download mode">
            {MODES.map((m) => (
              <button
                key={m.mode}
                role="radio"
                aria-checked={settings.downloadMode === m.mode}
                title={m.hint}
                className={`mode-btn${settings.downloadMode === m.mode ? " active" : ""}`}
                onClick={() => updateSettings({ downloadMode: m.mode })}
              >
                {m.icon}
                {m.label}
              </button>
            ))}
          </div>
          <button className="mode-btn paste" onClick={paste}>
            <IconClipboard width={17} height={17} />
            paste
          </button>
        </div>

        {error && (
          <div className="save-error" role="alert">
            <span>{error}</span>
            <button className="btn sm icon" onClick={() => setError(null)} aria-label="dismiss">
              <IconClose width={14} height={14} />
            </button>
          </div>
        )}
      </div>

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
      /* the queue panel will show the failure */
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" /* outside clicks never close dialogs (AGENTS.md) */>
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
