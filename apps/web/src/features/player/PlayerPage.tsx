import { useCallback, useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import Hls from "hls.js";
import { errorMessage, isLowRes, type MediaItem, type SkipStepSeconds } from "@vpd/shared";
import {
  formatBytes,
  formatDuration,
  getMedia,
  listMedia,
  mediaDownloadUrl,
  mediaStreamUrl,
  mediaThumbUrl,
  requestMedia,
  saveToDevice,
  updateMedia,
} from "../../lib/api";
import { hrefFor, navigate } from "../../lib/router";
import { buildRequest, useSettings } from "../../lib/settings";
import { tunnelIdFromUrl, useQueue } from "../queue/QueueContext";
import { POLISH_PRESETS, WebGLPolishRenderer, type PolishPreset } from "./webglPolish";
import { SuggestionRail } from "./SuggestionRail";
import { resolveDirectStream, type ResolvedStream } from "./streamClient";
import { recordLocalTaste, type SuggestionItem } from "./suggestionsEngine";
import EnhanceDialog from "../enhance/EnhanceDialog";
import { VoiceMatchDialog } from "../voice/VoiceMatchDialog";
import "./player.css";

const MIN_SPEED = 0.2;
const MAX_SPEED = 16.0;
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 3.0;
const SKIP_CHOICES: SkipStepSeconds[] = [5, 10, 15, 30];

function stepSpeed(current: number, dir: 1 | -1, coarse = false): number {
  if (coarse) return clamp(Math.round((current + dir) * 10) / 10, MIN_SPEED, MAX_SPEED);
  let delta = 0.1;
  if (dir > 0) {
    if (current >= 8) delta = 1.0;
    else if (current >= 3) delta = 0.5;
  } else {
    if (current > 8) delta = 1.0;
    else if (current > 3) delta = 0.5;
  }
  return clamp(Math.round((current + dir * delta) * 10) / 10, MIN_SPEED, MAX_SPEED);
}

const LS_SPEED = "qp_speed";
const LS_SKIP = "qp_skip";
const LS_VOL = "qp_vol";
const LS_PILL = "qp_pill_pos";
const LS_POLISH = "qp_polish";
const LS_SUGGESTIONS = "qp_suggestions";

function readSuggestionsPref(): boolean {
  try {
    return localStorage.getItem(LS_SUGGESTIONS) !== "false";
  } catch {
    return true;
  }
}

function readPolish(): PolishPreset {
  try {
    const raw = localStorage.getItem(LS_POLISH);
    if (raw && (POLISH_PRESETS as readonly string[]).includes(raw)) return raw as PolishPreset;
  } catch {
  }
  return "off";
}

interface LocalMedia {
  url: string;
  name: string;
}

function readNum(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

function readSkip(): SkipStepSeconds {
  const n = readNum(LS_SKIP, 5);
  return SKIP_CHOICES.includes(n as SkipStepSeconds) ? (n as SkipStepSeconds) : 5;
}

function readPillPos(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(LS_PILL);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof parsed.x === "number" && typeof parsed.y === "number" && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
  }
  return null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT" && (target as HTMLInputElement).type !== "range") return true;
  return false;
}

export default function PlayerPage({ mediaId }: { mediaId: string | null }) {
  const settings = useSettings();
  const { track } = useQueue();
  const [media, setMedia] = useState<MediaItem | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const [loading, setLoading] = useState<boolean>(mediaId !== null);
  const [notFound, setNotFound] = useState<boolean>(false);
  const [recent, setRecent] = useState<MediaItem[]>([]);
  const [localFile, setLocalFile] = useState<LocalMedia | null>(null);
  const [remoteStream, setRemoteStream] = useState<ResolvedStream | null>(null);
  const [resolvingUrl, setResolvingUrl] = useState<string | null>(null);
  const [streamSaving, setStreamSaving] = useState(false);
  const [streamSavedUrl, setStreamSavedUrl] = useState<string | null>(null);
  const [upNextItems, setUpNextItems] = useState<SuggestionItem[]>([]);
  const [upNextHasMore, setUpNextHasMore] = useState(false);
  const [nextPageSeq, setNextPageSeq] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speed, setSpeedState] = useState<number>(() => clamp(readNum(LS_SPEED, 1.0), MIN_SPEED, MAX_SPEED));
  const [skipSec, setSkipSecState] = useState<SkipStepSeconds>(() => readSkip());
  const [volume, setVolumeState] = useState<number>(() => clamp(readNum(LS_VOL, 1.0), 0, 1));
  const [muted, setMuted] = useState<boolean>(() => readNum(LS_VOL, 1.0) === 0);

  const [zoom, setZoomState] = useState(1.0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [pillPos, setPillPos] = useState<{ x: number; y: number } | null>(() => readPillPos());
  const [pillHidden, setPillHidden] = useState(false);
  const [uiHidden, setUiHidden] = useState(false);
  const [draggingVideo, setDraggingVideo] = useState(false);

  const [polish, setPolishState] = useState<PolishPreset>(() => readPolish());
  const [splitCompare, setSplitCompare] = useState(false);
  const [webglReady, setWebglReady] = useState(true);
  const [showSuggestions, setShowSuggestions] = useState<boolean>(() => readSuggestionsPref());
  const [voiceOpen, setVoiceOpen] = useState(false);

  const [scrubbing, setScrubbing] = useState(false);
  const [hoverTip, setHoverTip] = useState({ pct: 0, time: 0 });

  const [osdText, setOsdText] = useState("");
  const [osdVisible, setOsdVisible] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<WebGLPolishRenderer | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const seekRowRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const osdTimerRef = useRef<number | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const lastSavedResumeRef = useRef<number>(0);
  const currentTimeRef = useRef<number>(0);
  const durationRef = useRef<number>(0);
  const blobUrlRef = useRef<string | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const playedKeysRef = useRef<Set<string>>(new Set());

  const speedRef = useRef(speed);
  speedRef.current = speed;
  const skipRef = useRef(skipSec);
  skipRef.current = skipSec;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const polishRef = useRef(polish);
  polishRef.current = polish;
  const splitCompareRef = useRef(splitCompare);
  splitCompareRef.current = splitCompare;
  const mediaIdRef = useRef(mediaId);
  mediaIdRef.current = mediaId;
  const localFileRef = useRef(localFile);
  localFileRef.current = localFile;
  const remoteStreamRef = useRef(remoteStream);
  remoteStreamRef.current = remoteStream;

  const videoSrc = remoteStream ? remoteStream.playbackUrl : localFile ? localFile.url : mediaId ? mediaStreamUrl(mediaId) : null;
  const useHlsJs = Boolean(remoteStream?.isHls && Hls.isSupported());
  const activeTitle = remoteStream ? remoteStream.title : localFile ? localFile.name : media?.title ?? null;

  const showOsd = useCallback((msg: string) => {
    setOsdText(msg);
    setOsdVisible(true);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsdVisible(false), 750);
  }, []);

  const resetIdle = useCallback(() => {
    setUiHidden(false);
    if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
    const v = videoRef.current;
    if (v && !v.paused && (v.src || v.currentSrc || hlsRef.current)) {
      idleTimerRef.current = window.setTimeout(() => setUiHidden(true), 2200);
    }
  }, []);

  const applySpeed = useCallback(
    (next: number, announce = true) => {
      const clamped = clamp(Math.round(next * 10) / 10, MIN_SPEED, MAX_SPEED);
      setSpeedState(clamped);
      speedRef.current = clamped;
      if (videoRef.current) {
        try {
          videoRef.current.playbackRate = clamped;
        } catch {
        }
      }
      try {
        localStorage.setItem(LS_SPEED, String(clamped));
      } catch {
      }
      if (announce) showOsd(`${clamped.toFixed(1)}x`);
    },
    [showOsd],
  );

  const applySkip = useCallback(
    (sec: SkipStepSeconds, announce = true) => {
      setSkipSecState(sec);
      skipRef.current = sec;
      try {
        localStorage.setItem(LS_SKIP, String(sec));
      } catch {
      }
      if (announce) showOsd(`skip ±${sec}s`);
    },
    [showOsd],
  );

  const applyVolume = useCallback(
    (next: number, announce = true) => {
      const clamped = clamp(Math.round(next * 100) / 100, 0, 1);
      setVolumeState(clamped);
      volumeRef.current = clamped;
      const isMuted = clamped === 0;
      setMuted(isMuted);
      if (videoRef.current) {
        videoRef.current.volume = clamped;
        videoRef.current.muted = isMuted;
      }
      try {
        localStorage.setItem(LS_VOL, String(clamped));
      } catch {
      }
      if (announce) showOsd(isMuted ? "muted" : `vol ${Math.round(clamped * 100)}%`);
    },
    [showOsd],
  );

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.muted && volumeRef.current === 0) {
      applyVolume(0.5, true);
      return;
    }
    const nextMuted = !v.muted;
    v.muted = nextMuted;
    setMuted(nextMuted);
    showOsd(nextMuted ? "muted" : `vol ${Math.round(v.volume * 100)}%`);
  }, [applyVolume, showOsd]);

  const autoMutedRef = useRef(false);
  const startPlayback = useCallback(
    (v: HTMLVideoElement) => {
      v.play().catch((err: unknown) => {
        if ((err as { name?: string } | null)?.name !== "NotAllowedError") return;
        v.muted = true;
        autoMutedRef.current = true;
        setMuted(true);
        v.play()
          .then(() => showOsd("playing muted · press m for sound"))
          .catch(() => showOsd("press play to start"));
      });
    },
    [showOsd],
  );

  const applyZoom = useCallback(
    (next: number, announce = true) => {
      const clamped = clamp(Math.round(next * 100) / 100, MIN_ZOOM, MAX_ZOOM);
      setZoomState(clamped);
      zoomRef.current = clamped;
      if (announce) showOsd(`zoom ${Math.round(clamped * 100)}%`);
    },
    [showOsd],
  );

  const resetView = useCallback(
    (announce = true) => {
      setZoomState(1.0);
      zoomRef.current = 1.0;
      setPan({ x: 0, y: 0 });
      panRef.current = { x: 0, y: 0 };
      if (announce) showOsd("100% centered");
    },
    [showOsd],
  );

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.duration)) return;
      const next = clamp(v.currentTime + delta, 0, v.duration);
      v.currentTime = next;
      currentTimeRef.current = next;
      setCurrentTime(next);
      showOsd(`${delta > 0 ? "+" : ""}${delta}s`);
    },
    [showOsd],
  );

  const applyPolish = useCallback(
    (next: PolishPreset, announce = true) => {
      setPolishState(next);
      polishRef.current = next;
      if (next === "off") setSplitCompare(false);
      try {
        localStorage.setItem(LS_POLISH, next);
      } catch {
      }
      if (announce) showOsd(`polish: ${next}`);
    },
    [showOsd],
  );

  const toggleSuggestions = useCallback(() => {
    setShowSuggestions((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(LS_SUGGESTIONS, String(next));
      } catch {
      }
      showOsd(next ? "side cards: on" : "side cards: off");
      return next;
    });
  }, [showOsd]);

  const cyclePolish = useCallback(() => {
    const idx = POLISH_PRESETS.indexOf(polishRef.current);
    const next = POLISH_PRESETS[(idx + 1) % POLISH_PRESETS.length];
    applyPolish(next, true);
  }, [applyPolish]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v || (!v.src && !v.currentSrc && !hlsRef.current)) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const toggleFs = useCallback(() => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      stageRef.current?.requestFullscreen?.().catch(() => {});
    }
  }, []);

  const togglePip = useCallback(async () => {
    const v = videoRef.current;
    if (!document.pictureInPictureEnabled || !v || (!v.src && !v.currentSrc && !hlsRef.current)) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
    }
  }, []);

  const saveResumeNow = useCallback((time: number) => {
    if (!Number.isFinite(time) || time < 0) return;
    if (remoteStreamRef.current) return;
    const rounded = Math.floor(time);
    const activeLocal = localFileRef.current;
    const activeMediaId = mediaIdRef.current;
    if (activeLocal) {
      try {
        localStorage.setItem(`qp_pos_${activeLocal.name}`, String(rounded));
      } catch {
      }
    } else if (activeMediaId) {
      updateMedia(activeMediaId, { resumeSec: rounded }).catch(() => {});
    }
    lastSavedResumeRef.current = Date.now();
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (mediaId) {
      playedKeysRef.current.add(`lib:${mediaId}`);
      setRemoteStream(null);
      setLocalFile(null);
      setLoading(true);
      setNotFound(false);
      getMedia(mediaId)
        .then((item) => {
          if (cancelled) return;
          if (!item) setNotFound(true);
          setMedia(item);
        })
        .catch(() => {
          if (!cancelled) setNotFound(true);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      setMedia(null);
      setLoading(false);
      setNotFound(false);
      listMedia()
        .then((items) => {
          if (!cancelled) setRecent(items.slice(0, 12));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [mediaId]);

  useEffect(() => {
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      resolveAbortRef.current?.abort();
      hlsRef.current?.destroy();
      hlsRef.current = null;
      if (currentTimeRef.current > 0 && (mediaIdRef.current || localFileRef.current) && !remoteStreamRef.current) {
        saveResumeNow(currentTimeRef.current);
      }
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, [saveResumeNow]);

  useEffect(() => {
    const video = videoRef.current;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (!video || !remoteStream?.isHls) return;

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsRef.current = hls;
      hls.loadSource(remoteStream.playbackUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        video.playbackRate = speedRef.current;
        video.volume = volumeRef.current;
        startPlayback(video);
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
        } else {
          hls.destroy();
          if (hlsRef.current === hls) hlsRef.current = null;
          showOsd("stream error — try another or save");
        }
      });
      return () => {
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = remoteStream.playbackUrl;
    }
  }, [remoteStream, showOsd, startPlayback]);

  const openLocalFile = useCallback(
    (file: File) => {
      resolveAbortRef.current?.abort();
      setResolvingUrl(null);
      setRemoteStream(null);
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
      const url = URL.createObjectURL(file);
      blobUrlRef.current = url;
      setMedia(null);
      setNotFound(false);
      setLoading(false);
      setLocalFile({ url, name: file.name });
      setCurrentTime(0);
      setDuration(0);
      resetView(false);
    },
    [resetView],
  );

  const playSuggestion = useCallback(
    async (item: SuggestionItem) => {
      recordLocalTaste(item.uploader);
      const current = videoRef.current;
      if (current && autoMutedRef.current) {
        autoMutedRef.current = false;
        current.muted = false;
        setMuted(false);
      }
      if (item.libraryMediaId) {
        resolveAbortRef.current?.abort();
        setResolvingUrl(null);
        setRemoteStream(null);
        setLocalFile(null);
        playedKeysRef.current.add(`lib:${item.libraryMediaId}`);
        navigate(`/player/${encodeURIComponent(item.libraryMediaId)}`);
        return;
      }
      if (!item.url) return;

      resolveAbortRef.current?.abort();
      const ctrl = new AbortController();
      resolveAbortRef.current = ctrl;
      setResolvingUrl(item.url);
      current?.pause();
      showOsd("loading ad-free stream...");

      const res = await resolveDirectStream(item.url, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setResolvingUrl(null);

      if (!res.ok) {
        if (res.code !== "aborted") showOsd(errorMessage(res.code));
        return;
      }

      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
      setLocalFile(null);
      setNotFound(false);
      setLoading(false);
      setStreamSavedUrl(null);
      setRemoteStream(res.stream);
      playedKeysRef.current.add(`url:${item.url}`);
      setCurrentTime(0);
      setDuration(res.stream.durationSec ?? 0);
      resetView(false);
      showOsd(`playing: ${res.stream.title.slice(0, 28)}`);
    },
    [resetView, showOsd],
  );

  const prefetchedRef = useRef(new Set<string>());
  useEffect(() => {
    const upcoming = upNextItems
      .filter((item) => !item.libraryMediaId && item.url && item.url !== remoteStream?.sourceUrl && !prefetchedRef.current.has(item.url))
      .slice(0, 2);
    for (const item of upcoming) {
      prefetchedRef.current.add(item.url);
      void resolveDirectStream(item.url);
    }
  }, [upNextItems, remoteStream?.sourceUrl]);

  const handleRailItemsChange = useCallback((items: SuggestionItem[], meta: { page: number; hasMore: boolean }) => {
    setUpNextItems(items);
    setUpNextHasMore(meta.hasMore);
  }, []);

  const playNext = useCallback(() => {
    if (resolvingUrl) return;
    const isCurrent = (item: SuggestionItem) =>
      Boolean(media?.id && !remoteStream && item.libraryMediaId === media.id) ||
      Boolean(remoteStream?.sourceUrl && item.url && item.url === remoteStream.sourceUrl);
    const keyOf = (item: SuggestionItem) => (item.libraryMediaId ? `lib:${item.libraryMediaId}` : `url:${item.url}`);

    const fresh = upNextItems.find((item) => !isCurrent(item) && !playedKeysRef.current.has(keyOf(item)));
    if (fresh) {
      void playSuggestion(fresh);
      return;
    }
    if (upNextHasMore) {
      setNextPageSeq((s) => s + 1);
      showOsd("loading next 8 samples...");
      return;
    }
    const fallback = upNextItems.find((item) => !isCurrent(item));
    if (fallback) {
      void playSuggestion(fallback);
    } else {
      showOsd("no next video in list");
    }
  }, [media?.id, playSuggestion, remoteStream, resolvingUrl, showOsd, upNextHasMore, upNextItems]);

  const saveCurrentStreamToLibrary = useCallback(async () => {
    if (!remoteStream || streamSaving || streamSavedUrl === remoteStream.sourceUrl) return;
    setStreamSaving(true);
    try {
      const res = await requestMedia(buildRequest(remoteStream.sourceUrl, settings));
      if (res.status === "tunnel" || res.status === "redirect") {
        const tid = tunnelIdFromUrl(res.url);
        if (tid) track(tid);
        setStreamSavedUrl(remoteStream.sourceUrl);
        showOsd("queued to save in library");
      } else if (res.status === "error") {
        showOsd(errorMessage(res.error.code));
      }
    } finally {
      setStreamSaving(false);
    }
  }, [remoteStream, settings, showOsd, streamSavedUrl, streamSaving, track]);

  useEffect(() => {
    if (!videoSrc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toLowerCase();
      resetIdle();

      if (k === "a") {
        e.preventDefault();
        applySpeed(stepSpeed(speedRef.current, -1, e.shiftKey));
      } else if (k === "d") {
        e.preventDefault();
        applySpeed(stepSpeed(speedRef.current, 1, e.shiftKey));
      } else if (k === "s" || k === "r") {
        e.preventDefault();
        applySpeed(1.0);
      } else if (k === "v") {
        e.preventDefault();
        setPillHidden((h) => !h);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekBy(-skipRef.current);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekBy(skipRef.current);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        applyVolume(volumeRef.current + 0.05);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        applyVolume(volumeRef.current - 0.05);
      } else if (k === "m") {
        e.preventDefault();
        toggleMute();
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        applyZoom(zoomRef.current - 0.1);
      } else if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        applyZoom(zoomRef.current + 0.1);
      } else if (e.key === "0") {
        e.preventDefault();
        resetView();
      } else if (e.key === " " || k === "k") {
        e.preventDefault();
        togglePlay();
      } else if (k === "f") {
        e.preventDefault();
        toggleFs();
      } else if (k === "e") {
        e.preventDefault();
        cyclePolish();
      } else if (k === "g") {
        e.preventDefault();
        toggleSuggestions();
      } else if (k === "n") {
        e.preventDefault();
        playNext();
      } else if (k === "b" && polishRef.current !== "off") {
        e.preventDefault();
        setSplitCompare((prev) => {
          const next = !prev;
          showOsd(next ? "compare: before | after" : "compare: off");
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [videoSrc, applySpeed, applyVolume, applyZoom, cyclePolish, playNext, resetIdle, resetView, seekBy, showOsd, toggleFs, toggleMute, togglePlay, toggleSuggestions]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!videoSrc || !canvas || !video || polish === "off") {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      return;
    }

    const renderer = WebGLPolishRenderer.create(canvas);
    if (!renderer) {
      setWebglReady(false);
      return;
    }
    setWebglReady(true);
    rendererRef.current = renderer;

    let stopped = false;
    let rafId = 0;
    let vfcId = 0;

    const drawFrame = () => {
      if (stopped) return;
      const preset = polishRef.current;
      if (preset === "off") return;
      renderer.render(video, preset, splitCompareRef.current ? 0.5 : null);
    };

    const scheduleNext = () => {
      if (stopped) return;
      if ("requestVideoFrameCallback" in video) {
        vfcId = (video as HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number }).requestVideoFrameCallback(() => {
          drawFrame();
          scheduleNext();
        });
      } else {
        rafId = window.requestAnimationFrame(() => {
          drawFrame();
          scheduleNext();
        });
      }
    };

    drawFrame();
    scheduleNext();

    const onSeekOrMeta = () => drawFrame();
    video.addEventListener("seeked", onSeekOrMeta);
    video.addEventListener("loadeddata", onSeekOrMeta);
    video.addEventListener("play", onSeekOrMeta);

    return () => {
      stopped = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (vfcId && "cancelVideoFrameCallback" in video) {
        (video as HTMLVideoElement & { cancelVideoFrameCallback: (id: number) => void }).cancelVideoFrameCallback(vfcId);
      }
      video.removeEventListener("seeked", onSeekOrMeta);
      video.removeEventListener("loadeddata", onSeekOrMeta);
      video.removeEventListener("play", onSeekOrMeta);
      renderer.dispose();
      if (rendererRef.current === renderer) rendererRef.current = null;
    };
  }, [videoSrc, polish, splitCompare]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || !videoSrc) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      applyZoom(zoomRef.current + (e.deltaY < 0 ? 0.1 : -0.1));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [videoSrc, applyZoom]);

  const vidDragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, panX0: 0, panY0: 0 });

  const onVideoPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    vidDragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      panX0: panRef.current.x,
      panY0: panRef.current.y,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onVideoPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = vidDragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
      d.moved = true;
      setDraggingVideo(true);
    }
    if (d.moved) {
      const next = { x: d.panX0 + dx, y: d.panY0 + dy };
      panRef.current = next;
      setPan(next);
    }
  };

  const onVideoPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = vidDragRef.current;
    if (!d.active) return;
    d.active = false;
    setDraggingVideo(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
    }
    if (!d.moved) togglePlay();
  };

  const pillDragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, left0: 0, top0: 0 });

  const onPillPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const stageEl = stageRef.current;
    const pillEl = pillRef.current;
    if (!stageEl || !pillEl) return;
    const stageRect = stageEl.getBoundingClientRect();
    const pillRect = pillEl.getBoundingClientRect();
    pillDragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      left0: pillRect.left - stageRect.left,
      top0: pillRect.top - stageRect.top,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPillPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = pillDragRef.current;
    const stageEl = stageRef.current;
    const pillEl = pillRef.current;
    if (!d.active || !stageEl || !pillEl) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) d.moved = true;
    if (d.moved) {
      const maxX = Math.max(0, stageEl.clientWidth - pillEl.offsetWidth);
      const maxY = Math.max(0, stageEl.clientHeight - pillEl.offsetHeight);
      setPillPos({ x: clamp(d.left0 + dx, 0, maxX), y: clamp(d.top0 + dy, 0, maxY) });
    }
  };

  const onPillPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = pillDragRef.current;
    if (!d.active) return;
    d.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
    }
    if (d.moved && pillPos) {
      try {
        localStorage.setItem(LS_PILL, JSON.stringify(pillPos));
      } catch {
      }
    } else if ((e.target as HTMLElement).dataset.role === "speed-label") {
      applySpeed(1.0);
    }
  };

  const computeScrub = (clientX: number) => {
    const row = seekRowRef.current;
    const v = videoRef.current;
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const r = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    const dur = v?.duration || durationRef.current || 0;
    const t = r * dur;
    setHoverTip({ pct: r * 100, time: t });
    if (scrubbing && v && dur > 0) {
      v.currentTime = t;
      currentTimeRef.current = t;
      setCurrentTime(t);
    }
  };

  const onSeekDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    setScrubbing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    const row = seekRowRef.current;
    const v = videoRef.current;
    if (row && v && v.duration) {
      const rect = row.getBoundingClientRect();
      const r = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const t = r * v.duration;
      setHoverTip({ pct: r * 100, time: t });
      v.currentTime = t;
      currentTimeRef.current = t;
      setCurrentTime(t);
    }
  };

  const onSeekMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    computeScrub(e.clientX);
  };

  const onSeekUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    setScrubbing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
    }
  };

  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (e.currentTarget === e.target) setDragOver(false);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) openLocalFile(file);
  };

  const blurBtn = (e: React.MouseEvent<HTMLButtonElement>) => e.currentTarget.blur();

  const onLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = speedRef.current;
    v.volume = volumeRef.current;
    v.muted = muted;
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    durationRef.current = dur;
    setDuration(dur);

    let resumeAt = 0;
    if (!remoteStream && media && media.resumeSec > 3) {
      resumeAt = media.resumeSec;
    } else if (!remoteStream && localFile) {
      resumeAt = readNum(`qp_pos_${localFile.name}`, 0);
    }
    if (resumeAt > 3 && dur > 8 && resumeAt < dur - 5) {
      v.currentTime = resumeAt;
      currentTimeRef.current = resumeAt;
      setCurrentTime(resumeAt);
    }
    startPlayback(v);
  };

  const onTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = v.currentTime || 0;
    currentTimeRef.current = t;
    if (!scrubbing) setCurrentTime(t);
    if (Date.now() - lastSavedResumeRef.current >= 5000) {
      saveResumeNow(t);
    }
  };

  const progressPct = duration > 0 ? clamp((currentTime / duration) * 100, 0, 100) : 0;

  return (
    <div className="player-shell">
      <header className="player-header">
        <div className="player-header-left">
          <button type="button" className="btn sm" onClick={() => navigate("/library")}>
            ← library
          </button>
          <div className="player-title-wrap">
            <div className="player-title">{activeTitle ?? "player"}</div>
            {remoteStream && (
              <div className="player-sub">
                <span className="player-stream-badge">ad-free stream</span>
                <span>{remoteStream.platform}</span>
                {remoteStream.width && remoteStream.height && <span>{remoteStream.width}×{remoteStream.height}</span>}
                {remoteStream.uploader && <span>{remoteStream.uploader}</span>}
              </div>
            )}
            {!remoteStream && media && (
              <div className="player-sub">
                <span>{media.platform}</span>
                {media.width && media.height && <span>{media.width}×{media.height}</span>}
                {media.sizeBytes > 0 && <span>{formatBytes(media.sizeBytes)}</span>}
                {media.wasRemuxed && <span>remuxed</span>}
              </div>
            )}
            {!remoteStream && !media && localFile && <div className="player-sub">local file</div>}
          </div>
        </div>

        <div className="player-header-right">
          {!remoteStream && media && media.audioCodec && (
            <button
              type="button"
              className="btn sm"
              title="extract clean speech clip at current timestamp or find matching ElevenLabs voice"
              onClick={() => {
                videoRef.current?.pause();
                setVoiceOpen(true);
              }}
            >
              find voice
            </button>
          )}
          <button type="button" className="btn sm" onClick={() => fileInputRef.current?.click()}>
            open file
          </button>
          {!remoteStream && media?.width && media.height ? (
            <button
              type="button"
              className={`btn sm${isLowRes(media.width, media.height) ? " accent" : ""}`}
              title="upscale into a new, sharper copy"
              onClick={() => setEnhancing(true)}
            >
              upscale
            </button>
          ) : null}
          {remoteStream ? (
            <button
              type="button"
              className="btn sm primary"
              disabled={streamSaving || streamSavedUrl === remoteStream.sourceUrl}
              onClick={() => void saveCurrentStreamToLibrary()}
            >
              {streamSavedUrl === remoteStream.sourceUrl ? "queued ✓" : streamSaving ? "saving..." : "save to library"}
            </button>
          ) : (
            media && (
              <button
                type="button"
                className="btn sm primary"
                onClick={() => saveToDevice(mediaDownloadUrl(media.id), media.filename)}
              >
                save to device
              </button>
            )
          )}
        </div>
      </header>
      {enhancing && media && <EnhanceDialog media={media} onClose={() => setEnhancing(false)} />}

      <input
        ref={fileInputRef}
        type="file"
        className="sr-file-input"
        accept="video/*,audio/*,.mp4,.mkv,.webm,.mov,.m4v,.mp3,.m4a,.ogg,.opus,.wav"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) openLocalFile(f);
          e.target.value = "";
        }}
      />

      {mediaId && loading && (
        <div className="player-picker-wrap">
          <div className="empty-state">loading media...</div>
        </div>
      )}

      {mediaId && !loading && notFound && (
        <div className="player-picker-wrap">
          <div className="empty-state">
            <p>couldn&apos;t find this item in the library.</p>
            <div style={{ marginTop: 14 }}>
              <button type="button" className="btn primary" onClick={() => navigate("/library")}>
                back to library
              </button>
            </div>
          </div>
        </div>
      )}

      {!videoSrc && !loading && !notFound && (
        <div
          className="player-picker-wrap"
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <div className="player-picker">
            <div className={`player-drop-card ${dragOver ? "drag-over" : ""}`}>
              <div className="section-title">open a video to play</div>
              <div className="section-desc" style={{ marginBottom: 0 }}>
                drop a local media file here, pick one from disk, or choose from your library below.
              </div>
              <div className="player-drop-actions">
                <button type="button" className="btn primary" onClick={() => fileInputRef.current?.click()}>
                  open local file
                </button>
                <a className="btn" href={hrefFor("/library")}>
                  browse library
                </a>
                <a className="btn" href={hrefFor("/")}>
                  download url
                </a>
              </div>
            </div>

            {recent.length > 0 && (
              <div className="section">
                <div className="section-title">recent in library</div>
                <div className="section-desc">click any item to resume where you left off.</div>
                <div className="recent-list">
                  {recent.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="recent-row"
                      onClick={() => navigate(`/player/${encodeURIComponent(item.id)}`)}
                    >
                      {item.width && item.height ? (
                        <img
                          src={mediaThumbUrl(item.id)}
                          alt=""
                          className="recent-thumb"
                          loading="lazy"
                          onError={(e) => {
                            e.currentTarget.style.display = "none";
                          }}
                        />
                      ) : null}
                      <div className="recent-main">
                        <div className="recent-title">{item.title}</div>
                        <div className="recent-meta">
                          <span>{item.platform}</span>
                          {item.durationSec !== null && <span>{formatDuration(item.durationSec)}</span>}
                          {item.width && item.height && <span>{item.width}×{item.height}</span>}
                          {item.sizeBytes > 0 && <span>{formatBytes(item.sizeBytes)}</span>}
                          {item.resumeSec > 3 && <span>resume at {formatDuration(item.resumeSec)}</span>}
                        </div>
                      </div>
                      <span className="muted" style={{ fontSize: 12 }}>play →</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="section">
              <div className="section-title">shortcuts</div>
              <div className="player-keys" style={{ marginTop: 8 }}>
                <div><kbd>A</kbd> / <kbd>D</kbd> speed (0.2–16.0x; <kbd>Shift</kbd> ±1x)</div>
                <div><kbd>S</kbd> or <kbd>R</kbd> reset speed to 1.0x</div>
                <div><kbd>←</kbd> / <kbd>→</kbd> skip (5s / 10s / 15s / 30s)</div>
                <div><kbd>↑</kbd> / <kbd>↓</kbd> volume ±5% · <kbd>M</kbd> mute</div>
                <div><kbd>-</kbd> / <kbd>=</kbd> or wheel zoom · <kbd>0</kbd> recenter</div>
                <div><kbd>Space</kbd> / <kbd>K</kbd> play · <kbd>F</kbd> fullscreen · <kbd>V</kbd> badge</div>
                <div><kbd>E</kbd> live gpu polish (subtle / crisp / vivid) · <kbd>B</kbd> before/after split</div>
                <div><kbd>G</kbd> toggle floating side suggestion cards · <kbd>N</kbd> next video</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {videoSrc && !notFound && (
        <div
          ref={stageRef}
          className={`player-stage ${uiHidden ? "ui-hidden hide-cursor" : ""} ${draggingVideo ? "dragging-video" : ""} ${dragOver ? "drag-over" : ""}`}
          onMouseMove={resetIdle}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <div
            className="player-video-wrap"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            onPointerDown={onVideoPointerDown}
            onPointerMove={onVideoPointerMove}
            onPointerUp={onVideoPointerUp}
            onDoubleClick={toggleFs}
          >
            <video
              ref={videoRef}
              className={`player-video ${polish !== "off" && webglReady ? "canvas-active" : ""}`}
              crossOrigin={localFile ? undefined : "anonymous"}
              src={useHlsJs ? undefined : videoSrc}
              playsInline
              preload="metadata"
              onLoadedMetadata={onLoadedMetadata}
              onPlay={() => {
                setPlaying(true);
                playingRef.current = true;
                resetIdle();
              }}
              onPause={() => {
                setPlaying(false);
                playingRef.current = false;
                setUiHidden(false);
                if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
                if (videoRef.current) saveResumeNow(videoRef.current.currentTime);
              }}
              onTimeUpdate={onTimeUpdate}
              onEnded={() => {
                setPlaying(false);
                setUiHidden(false);
                saveResumeNow(0);
              }}
            />
            {polish !== "off" && webglReady && <canvas ref={canvasRef} className="player-canvas" />}
          </div>

          <div
            ref={pillRef}
            className={`vsc-pill ${pillHidden ? "hidden-hud" : ""}`}
            style={pillPos ? { left: pillPos.x, top: pillPos.y } : undefined}
            title="drag to move · click number to reset · A/D: speed up to 16x (Shift ±1x), V: hide"
            onPointerDown={onPillPointerDown}
            onPointerMove={onPillPointerMove}
            onPointerUp={onPillPointerUp}
          >
            <span className="vsc-speed" data-role="speed-label">
              {speed.toFixed(1)}
            </span>
            <div className="vsc-extra">
              <button
                type="button"
                className="vsc-btn"
                title="slower (A · Shift+A -1x)"
                onClick={(e) => {
                  blurBtn(e);
                  applySpeed(stepSpeed(speed, -1, e.shiftKey));
                }}
              >
                -
              </button>
              <button
                type="button"
                className="vsc-btn"
                title="faster (D · Shift+D +1x, up to 16x)"
                onClick={(e) => {
                  blurBtn(e);
                  applySpeed(stepSpeed(speed, 1, e.shiftKey));
                }}
              >
                +
              </button>
              {SKIP_CHOICES.map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`vsc-btn ${skipSec === sec ? "active" : ""}`}
                  onClick={(e) => {
                    blurBtn(e);
                    applySkip(sec);
                  }}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>

          <div className={`player-osd ${osdVisible ? "visible" : ""}`}>{osdText}</div>

          {resolvingUrl && (
            <div className="player-resolving-pill" role="status">
              resolving ad-free stream…
            </div>
          )}

          {activeTitle && (
            <SuggestionRail
              context={
                remoteStream
                  ? {
                      title: remoteStream.title,
                      platform: remoteStream.platform,
                      sourceUrl: remoteStream.sourceUrl,
                      extractorId: remoteStream.extractorId,
                      uploader: remoteStream.uploader,
                      filename: null,
                      currentMediaId: null,
                      durationSec: remoteStream.durationSec ?? (duration > 0 ? duration : null),
                      vertical: Boolean(
                        (remoteStream.height && remoteStream.width && remoteStream.height > remoteStream.width) ||
                          /\/shorts\//i.test(remoteStream.sourceUrl),
                      ),
                    }
                  : {
                      title: activeTitle,
                      platform: media?.platform ?? "local",
                      sourceUrl: media?.sourceUrl ?? null,
                      extractorId: media?.extractorId ?? null,
                      uploader: media?.uploader ?? null,
                      filename: media?.filename ?? localFile?.name ?? null,
                      currentMediaId: media?.id ?? null,
                      durationSec: media?.durationSec ?? (duration > 0 ? duration : null),
                      vertical: Boolean(
                        (media?.height && media?.width && media.height > media.width) ||
                          (media?.sourceUrl && /\/shorts\//i.test(media.sourceUrl)),
                      ),
                    }
              }
              visible={showSuggestions}
              loadingUrl={resolvingUrl}
              activeUrl={remoteStream?.sourceUrl ?? media?.sourceUrl ?? null}
              activeMediaId={remoteStream ? null : media?.id ?? null}
              nextPageSeq={nextPageSeq}
              onPlayItem={(item) => void playSuggestion(item)}
              onItemsChange={handleRailItemsChange}
              onClose={toggleSuggestions}
              onNotify={showOsd}
            />
          )}

          <div
            className="player-bottom"
            onMouseEnter={() => {
              if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
              setUiHidden(false);
            }}
            onMouseLeave={resetIdle}
          >
            <div
              ref={seekRowRef}
              className={`seek-row ${scrubbing ? "scrubbing" : ""}`}
              onPointerDown={onSeekDown}
              onPointerMove={onSeekMove}
              onPointerUp={onSeekUp}
            >
              <div className="seek-track">
                <div className="seek-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <div className="seek-tip" style={{ left: `${hoverTip.pct}%` }}>
                {formatDuration(hoverTip.time)}
              </div>
            </div>

            <div className="bar-actions">
              <div className="bar-left">
                <button
                  type="button"
                  className="mini-btn"
                  title="play / pause (Space)"
                  onClick={(e) => {
                    blurBtn(e);
                    togglePlay();
                  }}
                >
                  {playing ? "pause" : "play"}
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  title="skip back (Left Arrow)"
                  onClick={(e) => {
                    blurBtn(e);
                    seekBy(-skipSec);
                  }}
                >
                  ◀ {skipSec}s
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  title="skip forward (Right Arrow)"
                  onClick={(e) => {
                    blurBtn(e);
                    seekBy(skipSec);
                  }}
                >
                  {skipSec}s ▶
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  title="play next video from up-next (N)"
                  disabled={Boolean(resolvingUrl) || (upNextItems.length === 0 && !upNextHasMore)}
                  onClick={(e) => {
                    blurBtn(e);
                    playNext();
                  }}
                >
                  {resolvingUrl ? "loading…" : "next ⏭"}
                </button>
                <span className="time-text">
                  {formatDuration(currentTime)} / {formatDuration(duration)}
                </span>
              </div>

              <div className="bar-right">
                <div className="player-cluster" title="audio (M mute, Up/Down arrows ±5%)">
                  <button
                    type="button"
                    className="cluster-btn"
                    title="volume down (Down Arrow)"
                    onClick={(e) => {
                      blurBtn(e);
                      applyVolume(volume - 0.05);
                    }}
                  >
                    ▼
                  </button>
                  <button
                    type="button"
                    className="cluster-btn"
                    title="mute / unmute (M)"
                    onClick={(e) => {
                      blurBtn(e);
                      toggleMute();
                    }}
                  >
                    {muted ? "muted" : `${Math.round(volume * 100)}%`}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    className="vol-slider"
                    aria-label="volume"
                    onChange={(e) => applyVolume(Number(e.target.value), false)}
                    onMouseUp={(e) => e.currentTarget.blur()}
                  />
                  <button
                    type="button"
                    className="cluster-btn"
                    title="volume up (Up Arrow)"
                    onClick={(e) => {
                      blurBtn(e);
                      applyVolume(volume + 0.05);
                    }}
                  >
                    ▲
                  </button>
                </div>

                <div className="player-cluster" title="live gpu polish / upscaler (E cycle, B before/after split)">
                  <button
                    type="button"
                    className={`cluster-btn ${polish !== "off" ? "active" : ""}`}
                    title="cycle live gpu polish (E)"
                    onClick={(e) => {
                      blurBtn(e);
                      cyclePolish();
                    }}
                  >
                    {polish === "off" ? "polish" : `polish: ${polish}`}
                  </button>
                  {polish !== "off" && webglReady && (
                    <button
                      type="button"
                      className={`cluster-btn ${splitCompare ? "active" : ""}`}
                      title="before / after split compare (B)"
                      onClick={(e) => {
                        blurBtn(e);
                        setSplitCompare((prev) => {
                          const next = !prev;
                          showOsd(next ? "compare: before | after" : "compare: off");
                          return next;
                        });
                      }}
                    >
                      split
                    </button>
                  )}
                </div>

                <div className="player-cluster" title="zoom (- / + / wheel) · drag video to pan · 0 to reset">
                  <button
                    type="button"
                    className="cluster-btn"
                    title="zoom out (-)"
                    onClick={(e) => {
                      blurBtn(e);
                      applyZoom(zoom - 0.1);
                    }}
                  >
                    -
                  </button>
                  <button
                    type="button"
                    className="cluster-btn"
                    title="reset zoom & position (0)"
                    onClick={(e) => {
                      blurBtn(e);
                      resetView();
                    }}
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    className="cluster-btn"
                    title="zoom in (+)"
                    onClick={(e) => {
                      blurBtn(e);
                      applyZoom(zoom + 0.1);
                    }}
                  >
                    +
                  </button>
                </div>

                <button
                  type="button"
                  className="mini-btn"
                  title="toggle floating side suggestion cards (G)"
                  onClick={(e) => {
                    blurBtn(e);
                    toggleSuggestions();
                  }}
                >
                  {showSuggestions ? "cards: on" : "cards"}
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  title="picture-in-picture"
                  onClick={(e) => {
                    blurBtn(e);
                    togglePip();
                  }}
                >
                  pip
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  title="fullscreen (F)"
                  onClick={(e) => {
                    blurBtn(e);
                    toggleFs();
                  }}
                >
                  full
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {voiceOpen && media && (
        <VoiceMatchDialog
          media={media}
          initialStartSec={Math.floor(currentTime)}
          onClose={() => setVoiceOpen(false)}
        />
      )}
    </div>
  );
}
