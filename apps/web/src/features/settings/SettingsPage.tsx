import { useEffect, useState, type ReactNode } from "react";
import {
  AUDIO_BITRATES,
  AUDIO_FORMATS,
  COOKIE_BROWSERS,
  FILENAME_STYLES,
  LOCAL_PROCESSING_MODES,
  VIDEO_QUALITIES,
  YOUTUBE_VIDEO_CODECS,
  YOUTUBE_VIDEO_CONTAINERS,
  type InstanceInfo,
} from "@vpd/shared";
import { API_BASE, getInstanceInfo } from "../../lib/api";
import { hrefFor } from "../../lib/router";
import { resetSettings, updateSettings, useSettings, type AppSettings } from "../../lib/settings";
import "./settings.css";

const TABS = [
  { id: "appearance", label: "appearance" },
  { id: "video", label: "video" },
  { id: "audio", label: "audio" },
  { id: "metadata", label: "metadata" },
  { id: "advanced", label: "advanced" },
] as const;
type TabId = (typeof TABS)[number]["id"];

function Section({ title, desc, children }: { title: string; desc?: ReactNode; children: ReactNode }) {
  return (
    <section className="section">
      <h3 className="section-title">{title}</h3>
      {desc && <p className="section-desc">{desc}</p>}
      {children}
    </section>
  );
}

function Choice<K extends keyof AppSettings>({
  name,
  options,
  labels,
}: {
  name: K;
  options: readonly AppSettings[K][];
  labels?: Partial<Record<string, string>>;
}) {
  const s = useSettings();
  return (
    <div className="chips" role="radiogroup">
      {options.map((opt) => (
        <button
          key={String(opt)}
          role="radio"
          aria-checked={s[name] === opt}
          className={`chip${s[name] === opt ? " active" : ""}`}
          onClick={() => updateSettings({ [name]: opt } as Partial<AppSettings>)}
        >
          {labels?.[String(opt)] ?? String(opt)}
        </button>
      ))}
    </div>
  );
}

function Toggle({ name, label, desc }: { name: keyof AppSettings; label: string; desc?: string }) {
  const s = useSettings();
  const on = Boolean(s[name]);
  return (
    <label className="toggle-row">
      <span>
        <span className="toggle-label">{label}</span>
        {desc && <span className="toggle-desc">{desc}</span>}
      </span>
      <button
        role="switch"
        aria-checked={on}
        className={`switch${on ? " on" : ""}`}
        onClick={() => updateSettings({ [name]: !on } as Partial<AppSettings>)}
      >
        <span />
      </button>
    </label>
  );
}

function LangInput({ name, placeholder }: { name: "subtitleLang" | "youtubeDubLang"; placeholder: string }) {
  const s = useSettings();
  const [draft, setDraft] = useState(s[name] ?? "");
  const valid = draft === "" || /^[a-z]{2,3}$/.test(draft);
  return (
    <input
      className="input lang-input"
      placeholder={placeholder}
      maxLength={3}
      value={draft}
      aria-invalid={!valid}
      onChange={(e) => {
        const v = e.target.value.trim().toLowerCase();
        setDraft(v);
        if (v === "") updateSettings({ [name]: undefined } as Partial<AppSettings>);
        else if (/^[a-z]{2,3}$/.test(v)) updateSettings({ [name]: v } as Partial<AppSettings>);
      }}
    />
  );
}

const QUALITY_LABELS: Record<string, string> = { max: "8k+", "4320": "4320p", "2160": "2160p", "1440": "1440p", "1080": "1080p", "720": "720p", "480": "480p", "360": "360p", "240": "240p", "144": "144p" };
const CODEC_LABELS: Record<string, string> = { h264: "h264 + aac", av1: "av1 + opus", vp9: "vp9 + opus" };
const FILENAME_EXAMPLES: Record<string, string> = {
  classic: "dailymotion_xc2hhzu_464x824.mp4",
  basic: "Racing Hearts (824p).mp4",
  pretty: "Racing Hearts (824p, dailymotion).mp4",
  nerdy: "Racing Hearts (824p, avc1, dailymotion, xc2hhzu).mp4",
};

function Tab({ tab }: { tab: TabId }) {
  const s = useSettings();
  switch (tab) {
    case "appearance":
      return (
        <>
          <Section title="theme" desc="auto follows your system.">
            <Choice name="theme" options={["auto", "dark", "light"]} />
          </Section>
          <Section title="motion">
            <Toggle name="reduceMotion" label="reduce motion" desc="turns off animations and transitions." />
          </Section>
        </>
      );
    case "video":
      return (
        <>
          <Section title="video quality" desc="the highest quality to save. if it's not available, the next best one below it is used.">
            <Choice name="videoQuality" options={VIDEO_QUALITIES} labels={QUALITY_LABELS} />
          </Section>
          <Section
            title="preferred codec"
            desc="h264 plays everywhere. av1 and vp9 are smaller and can go higher than 1080p, but some players and editors can't open them."
          >
            <Choice name="youtubeVideoCodec" options={YOUTUBE_VIDEO_CODECS} labels={CODEC_LABELS} />
          </Section>
          <Section title="container" desc="auto picks mp4 for h264 and webm for av1/vp9. mkv fits any codec.">
            <Choice name="youtubeVideoContainer" options={YOUTUBE_VIDEO_CONTAINERS} />
          </Section>
          <Section title="extras">
            <Toggle name="allowH265" label="allow h265 / hevc" desc="when off, avoids hevc streams so clips edit cleanly in premiere/capcut/resolve." />
            <Toggle name="convertGif" label="convert looping videos to gif" desc="converts short silent clips (≤30s, like twitter/x loops) to high-quality palette gifs." />
            <Toggle name="youtubeHLS" label="prefer hls streams" desc="prioritizes m3u8/hls manifests over direct progressive/dash streams." />
          </Section>
        </>
      );
    case "audio":
      return (
        <>
          <Section title="audio format" desc="best keeps the original audio stream with no conversion. the others are converted with ffmpeg.">
            <Choice name="audioFormat" options={AUDIO_FORMATS} />
          </Section>
          <Section title="audio bitrate" desc={`used when converting${s.audioFormat === "best" || s.audioFormat === "wav" ? " (not used with the current format)" : ""}. a higher bitrate than the source doesn't add quality.`}>
            <Choice name="audioBitrate" options={AUDIO_BITRATES} labels={Object.fromEntries(AUDIO_BITRATES.map((b) => [b, `${b} kb/s`]))} />
          </Section>
          <Section title="sources">
            <Toggle name="youtubeBetterAudio" label="prefer higher quality audio" desc="sorts audio tracks by bitrate first." />
            <Toggle name="tiktokFullAudio" label="full original audio (tiktok)" desc="prioritizes the highest sample-rate / full original audio track." />
          </Section>
          <Section title="dub language" desc="iso 639-1 code like en or ja. empty = prefers original non-ai-dubbed audio track.">
            <LangInput name="youtubeDubLang" placeholder="original" />
          </Section>
        </>
      );
    case "metadata":
      return (
        <>
          <Section title="filename style" desc={<>example: <code>{FILENAME_EXAMPLES[s.filenameStyle]}</code></>}>
            <Choice name="filenameStyle" options={FILENAME_STYLES} />
          </Section>
          <Section title="metadata">
            <Toggle name="disableMetadata" label="strip all metadata" desc="skips embedding tags/covers/subtitles and losslessly wipes source container metadata & chapters (-map_metadata -1) — clean for editing & reposting." />
          </Section>
          <Section title="subtitles" desc="iso 639-1 code; embeds subtitles in both auto & mute modes when available (skipped when strip all metadata is on). empty = none.">
            <LangInput name="subtitleLang" placeholder="none" />
          </Section>
        </>
      );
    case "advanced":
      return <Advanced />;
  }
}

function Advanced() {
  const [info, setInfo] = useState<InstanceInfo | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    getInstanceInfo().then(setInfo, () => setOffline(true));
  }, []);

  return (
    <>
      <Section title="saving">
        <Toggle name="autoSave" label="save to this device when done" desc="every download is kept in the library either way; this also puts a copy in your browser's downloads folder." />
        <Toggle name="openQueueOnStart" label="open the queue when a download starts" />
      </Section>
      <Section title="processing">
        <Toggle name="remuxFragmented" label="fix unseekable videos automatically" desc="losslessly remuxes fragmented mp4s (common from hls/dash sites) so scrubbing and skipping work." />
      </Section>
      <Section title="local processing" desc="controls cobalt-compatible local processing preference. in local mode, all processing runs privately on this machine.">
        <Choice name="localProcessing" options={LOCAL_PROCESSING_MODES} />
      </Section>
      {info?.vpd?.cookies !== false && (
        <Section title="cookies from browser" desc="lets yt-dlp use your login for age-restricted or members-only videos. close the browser first, because some lock their cookie database while running.">
          <Choice name="cookiesFromBrowser" options={COOKIE_BROWSERS} />
        </Section>
      )}
      <Section title="instance">
        <div className="kv">
          <span>api</span>
          <code>{API_BASE}</code>
          <span>status</span>
          <span className={offline ? "bad" : "good"}>{offline ? "offline" : info ? "online" : "checking…"}</span>
          {info && (
            <>
              <span>version</span>
              <span>{info.cobalt.version}</span>
              <span>started</span>
              <span>{new Date(Number(info.cobalt.startTime)).toLocaleString()}</span>
            </>
          )}
        </div>
      </Section>
      <Section title="reset">
        <button
          className="btn danger"
          onClick={() => {
            if (confirm("reset all settings to their defaults?")) resetSettings();
          }}
        >
          reset all settings
        </button>
      </Section>
    </>
  );
}

export default function SettingsPage({ tab }: { tab: string | null }) {
  const active: TabId = (TABS.find((t) => t.id === tab)?.id ?? "appearance") as TabId;
  return (
    <div className="page settings-page">
      <h1 className="page-title">settings</h1>
      <div className="settings-tabs" role="tablist">
        {TABS.map((t) => (
          <a key={t.id} role="tab" aria-selected={active === t.id} className={`chip${active === t.id ? " active" : ""}`} href={hrefFor(`/settings/${t.id}`)}>
            {t.label}
          </a>
        ))}
      </div>
      <Tab tab={active} />
    </div>
  );
}
