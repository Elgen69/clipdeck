import { useEffect, useRef, useState } from "react";
import { errorMessage, type MediaItem, type VoiceCapabilities, type VoiceMatchItem, type VoiceMatchResponse, type VoiceStandIn } from "@vpd/shared";
import {
  API_BASE,
  auditionElevenLabsVoice,
  extractVoiceSample,
  formatDuration,
  getVoiceCapabilities,
  matchElevenLabsVoice,
  saveToDevice,
} from "../../lib/api";
import "../library/library.css";
import "./voice.css";
import { deleteAuditions, deleteRun, listRuns, loadAuditions, patchRun, saveAudition, saveRun, type SavedVoiceRun } from "./voiceRuns";

const LS_ELEVEN_KEY = "vpd_elevenlabs_key";
const DUR_OPTIONS = [10, 15, 20, 30] as const;

function readSavedKey(): string {
  try {
    return localStorage.getItem(LS_ELEVEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export interface VoiceMatchDialogProps {
  media: MediaItem;
  initialStartSec?: number;
  onClose: () => void;
}

export function VoiceMatchDialog({ media, initialStartSec = 0, onClose }: VoiceMatchDialogProps) {
  const [caps, setCaps] = useState<VoiceCapabilities | null>(null);
  const [startSec, setStartSec] = useState<number>(() => Math.max(0, Math.floor(initialStartSec)));
  const [durationSec, setDurationSec] = useState<number>(15);
  const [cleanLocal, setCleanLocal] = useState(true);
  const [isolateAudio, setIsolateAudio] = useState(false);
  const [autoAuditionTop3, setAutoAuditionTop3] = useState(true);
  const [apiKey, setApiKey] = useState<string>(() => readSavedKey());
  const [rememberKey, setRememberKey] = useState<boolean>(() => Boolean(readSavedKey()));
  const [gender, setGender] = useState("");
  const [topK, setTopK] = useState(8);

  const [clipBusy, setClipBusy] = useState(false);
  const [matchBusy, setMatchBusy] = useState(false);
  const [result, setResult] = useState<VoiceMatchResponse | null>(null);
  const [transcriptDraft, setTranscriptDraft] = useState("");
  const [auditionUrls, setAuditionUrls] = useState<Record<string, string>>({});
  const [auditionBusy, setAuditionBusy] = useState<Record<string, boolean>>({});
  const [auditionErr, setAuditionErr] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [standIns, setStandIns] = useState<Record<string, VoiceStandIn>>({});
  const [runs, setRuns] = useState<SavedVoiceRun[]>(() => listRuns(media.id));
  const [runId, setRunId] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  const blobUrlsRef = useRef<string[]>([]);
  const runIdRef = useRef<string | null>(null);
  const latestResult = useRef<VoiceMatchResponse | null>(null);
  const requestCloseRef = useRef<() => void>(() => onClose());

  const revokeAllAuditions = () => {
    for (const u of blobUrlsRef.current) URL.revokeObjectURL(u);
    blobUrlsRef.current = [];
  };

  const loadRun = (run: SavedVoiceRun) => {
    revokeAllAuditions();
    setAuditionUrls({});
    setAuditionBusy({});
    setAuditionErr({});
    setRunId(run.id);
    runIdRef.current = run.id;
    latestResult.current = run.result;
    setResult(run.result);
    setTranscriptDraft(run.transcript);
    setStartSec(run.startSec);
    setDurationSec(run.durationSec);
    setStandIns(run.standIns ?? {});
    setError(run.error);
    // bring back every "say same words" clip that was already generated for this run
    void loadAuditions(run.id).then((saved) => {
      if (runIdRef.current !== run.id) return;
      const urls: Record<string, string> = {};
      for (const [voiceId, blob] of Object.entries(saved)) {
        urls[voiceId] = URL.createObjectURL(blob);
        blobUrlsRef.current.push(urls[voiceId]);
      }
      setAuditionUrls(urls);
    });
  };

  useEffect(() => {
    void getVoiceCapabilities().then(setCaps);
    const last = listRuns(media.id)[0];
    if (last) loadRun(last); // reopen where you left off
    return () => revokeAllAuditions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // keep transcript edits with the saved run
  useEffect(() => {
    if (!runId) return;
    const t = window.setTimeout(() => patchRun(media.id, runId, { transcript: transcriptDraft }), 400);
    return () => window.clearTimeout(t);
  }, [transcriptDraft, runId, media.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handleKeyChange = (val: string) => {
    setApiKey(val);
    if (rememberKey) {
      try {
        if (val.trim()) localStorage.setItem(LS_ELEVEN_KEY, val.trim());
        else localStorage.removeItem(LS_ELEVEN_KEY);
      } catch {
        /* ignore */
      }
    }
  };

  const handleRememberToggle = (checked: boolean) => {
    setRememberKey(checked);
    try {
      if (checked && apiKey.trim()) localStorage.setItem(LS_ELEVEN_KEY, apiKey.trim());
      else localStorage.removeItem(LS_ELEVEN_KEY);
    } catch {
      /* ignore */
    }
  };

  const hintsFor = (voiceId: string): Pick<VoiceMatchItem, "gender" | "accent" | "age" | "useCase" | "description"> | undefined => {
    const v = result?.voices.find((x) => x.voiceId === voiceId) ?? latestResult.current?.voices.find((x) => x.voiceId === voiceId);
    return v ? { gender: v.gender, accent: v.accent, age: v.age, useCase: v.useCase, description: v.description } : undefined;
  };

  const runAudition = async (voiceId: string, textToSpeak: string) => {
    const cleanText = textToSpeak.replace(/\s+/g, " ").trim().slice(0, 240);
    if (!cleanText) return;
    setAuditionBusy((prev) => ({ ...prev, [voiceId]: true }));
    setAuditionErr((prev) => {
      const next = { ...prev };
      delete next[voiceId];
      return next;
    });

    const res = await auditionElevenLabsVoice({ voiceId, text: cleanText, hints: hintsFor(voiceId) }, apiKey);
    setAuditionBusy((prev) => ({ ...prev, [voiceId]: false }));
    if ("error" in res) {
      const msg = res.error === "error.voice.upstream_failed" && res.detail ? `elevenlabs said: ${res.detail}` : errorMessage(res.error);
      setAuditionErr((prev) => ({ ...prev, [voiceId]: msg }));
      return;
    }
    const url = URL.createObjectURL(res.blob);
    blobUrlsRef.current.push(url);
    setAuditionUrls((prev) => ({ ...prev, [voiceId]: url }));
    if (runIdRef.current) void saveAudition(runIdRef.current, voiceId, res.blob);
    const standIn = res.standIn;
    setStandIns((prev) => {
      const next = { ...prev };
      if (standIn) next[voiceId] = standIn;
      else delete next[voiceId];
      if (runIdRef.current) patchRun(media.id, runIdRef.current, { standIns: next });
      return next;
    });
  };

  const auditionTop = async (voiceIds: string[], textToSpeak: string) => {
    const cleanText = textToSpeak.replace(/\s+/g, " ").trim().slice(0, 240);
    if (!cleanText || voiceIds.length === 0) return;
    for (const id of voiceIds) await runAudition(id, cleanText); // one at a time: ElevenLabs limits concurrent requests
  };

  const handleDownloadClip = async () => {
    setClipBusy(true);
    setError(null);
    const res = await extractVoiceSample(media.id, { startSec, durationSec, cleanLocal });
    setClipBusy(false);
    if ("error" in res) {
      setError(errorMessage(res.error));
      return;
    }
    saveToDevice(res.blob, res.filename);
  };

  const handleRunAutoDetective = async () => {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const base: SavedVoiceRun = { id, at: new Date().toISOString(), startSec, durationSec, result: null, transcript: "", error: null, standIns: {} };
    setRunId(id);
    runIdRef.current = id;
    setStandIns({});
    setMatchBusy(true);
    setError(null);
    setResult(null);
    revokeAllAuditions();
    setAuditionUrls({});
    setAuditionBusy({});
    setAuditionErr({});

    const res = await matchElevenLabsVoice(
      media.id,
      {
        startSec,
        durationSec,
        cleanLocal,
        isolateAudio,
        transcribe: true,
        topK,
        ...(gender ? { gender } : {}),
      },
      apiKey,
    );
    setMatchBusy(false);
    if ("error" in res) {
      const msg = errorMessage(res.error);
      setError(msg);
      saveRun(media.id, { ...base, error: msg }); // saved even if the modal was closed meanwhile
      setRuns(listRuns(media.id));
      return;
    }
    setResult(res.data);
    latestResult.current = res.data;
    const spoken = res.data.transcript.slice(0, 240);
    setTranscriptDraft(spoken);
    saveRun(media.id, { ...base, result: res.data, transcript: spoken });
    setRuns(listRuns(media.id));

    // Automatically audition top 3 candidates speaking the EXACT transcribed words!
    if (autoAuditionTop3 && spoken && res.data.voices.length > 0) {
      const topIds = res.data.voices.slice(0, 3).map((v) => v.voiceId);
      void auditionTop(topIds, spoken);
    }
  };

  const copyVoiceId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      /* ignore */
    }
  };

  const busy = clipBusy || matchBusy;
  const speaking = Object.values(auditionBusy).some(Boolean);
  const requestClose = () => (busy || speaking ? setConfirmClose(true) : onClose());
  requestCloseRef.current = requestClose;
  const maxStart = media.durationSec ? Math.max(0, Math.floor(media.durationSec - 5)) : undefined;
  const hasKey = Boolean(apiKey.trim() || caps?.serverKeyConfigured);

  return (
    <div className="modal-backdrop" /* outside clicks never close dialogs (AGENTS.md) */>
      <div className="modal-card voice-card" role="dialog" aria-label="automated elevenlabs voice detective">
        <div className="modal-head">
          <h2>automated elevenlabs voice detective</h2>
          <button type="button" className="btn sm" onClick={requestClose}>
            close
          </button>
        </div>

        {confirmClose && (
          <div className="voice-confirm" role="alertdialog" aria-label="close while running?">
            <strong>{busy ? "the voice detective is still running." : "voices are still speaking."}</strong>
            <span>
              if you close now it keeps going and the result is <b>saved</b>. reopen voice on this video to see it.
            </span>
            <div className="voice-free-row">
              <button type="button" className="btn sm primary" onClick={() => setConfirmClose(false)}>
                keep open
              </button>
              <button type="button" className="btn sm" onClick={onClose}>
                close anyway
              </button>
            </div>
          </div>
        )}

        {runs.length > 0 && (
          <div className="voice-runs">
            <span className="muted">saved runs</span>
            {runs.map((r) => (
              <span key={r.id} className={`voice-run-chip${r.id === runId ? " active" : ""}`}>
                <button type="button" disabled={busy} onClick={() => loadRun(r)} title={new Date(r.at).toLocaleString()}>
                  {formatDuration(r.startSec)}–{formatDuration(r.startSec + r.durationSec)}
                  {r.error ? " · failed" : r.result ? ` · ${r.result.voices.length} voices` : ""}
                </button>
                <button
                  type="button"
                  aria-label="delete saved run"
                  disabled={busy}
                  onClick={() => {
                    deleteRun(media.id, r.id);
                    void deleteAuditions(r.id);
                    setRuns(listRuns(media.id));
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="voice-section-sub" style={{ marginBottom: 12 }}>
          extracts the exact speech timeframe from <code>{media.title}</code>, isolates vocals, transcribes the exact
          words spoken, finds the closest ElevenLabs voices, and relays those <strong>exact same words</strong> through
          each candidate so you can A/B compare by ear.
        </div>

        {/* Timeframe picker */}
        <div className="voice-window-row">
          <label className="modal-field voice-start-field">
            <span>start (sec) · {formatDuration(startSec)}</span>
            <input
              type="number"
              className="input"
              min={0}
              max={maxStart}
              value={startSec}
              disabled={busy}
              onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
            />
          </label>

          <div className="modal-field">
            <span>timeframe length</span>
            <div className="voice-dur-chips">
              {DUR_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`chip${durationSec === d ? " active" : ""}`}
                  disabled={busy}
                  onClick={() => setDurationSec(d)}
                >
                  {d}s
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="modal-fields">
          <label className="modal-field">
            <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span>elevenlabs api key (free plan = 10,000 credits/mo · BYOK)</span>
              <a
                href="https://elevenlabs.io/app/settings/api-keys"
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 11, textDecoration: "underline" }}
              >
                get free key ↗
              </a>
            </span>
            <input
              type="password"
              className="input"
              placeholder={caps?.serverKeyConfigured ? "using server ELEVENLABS_API_KEY (or override here)" : "sk_..."}
              value={apiKey}
              disabled={busy}
              onChange={(e) => handleKeyChange(e.target.value)}
            />
          </label>

          <label className="modal-check">
            <input
              type="checkbox"
              checked={rememberKey}
              disabled={busy}
              onChange={(e) => handleRememberToggle(e.target.checked)}
            />
            <span>remember api key in this browser (localStorage)</span>
          </label>

          <label className="modal-check">
            <input
              type="checkbox"
              checked={isolateAudio}
              disabled={busy}
              onChange={(e) => setIsolateAudio(e.target.checked)}
            />
            <span>strip background music/sfx via ElevenLabs Audio Isolation (optional — uses extra credits; leave off if speech is already clear)</span>
          </label>

          <label className="modal-check">
            <input
              type="checkbox"
              checked={autoAuditionTop3}
              disabled={busy}
              onChange={(e) => setAutoAuditionTop3(e.target.checked)}
            />
            <span>auto-audition top 3 matched voices speaking the exact transcribed words</span>
          </label>

          <label className="modal-check">
            <input
              type="checkbox"
              checked={cleanLocal}
              disabled={busy}
              onChange={(e) => setCleanLocal(e.target.checked)}
            />
            <span>apply local ffmpeg vocal cleanup (bandpass + denoise + loudness normalize)</span>
          </label>
        </div>

        <div className="voice-filters">
          <label className="modal-field">
            <span>gender filter</span>
            <select className="input" value={gender} disabled={busy} onChange={(e) => setGender(e.target.value)}>
              <option value="">any</option>
              <option value="male">male</option>
              <option value="female">female</option>
              <option value="neutral">neutral</option>
            </select>
          </label>
          <label className="modal-field">
            <span>max candidates</span>
            <select className="input" value={topK} disabled={busy} onChange={(e) => setTopK(Number(e.target.value))}>
              <option value={5}>top 5</option>
              <option value={8}>top 8</option>
              <option value={15}>top 15</option>
            </select>
          </label>
        </div>

        <div className="modal-actions" style={{ justifyContent: "flex-start", marginTop: 10 }}>
          <button
            type="button"
            className="btn primary"
            disabled={busy || !hasKey}
            onClick={() => void handleRunAutoDetective()}
          >
            {matchBusy ? "running automated pipeline..." : "run full auto voice detective"}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void handleDownloadClip()}>
            {clipBusy ? "extracting..." : "free clip export (.mp3)"}
          </button>
        </div>

        {!hasKey && (
          <div className="voice-free-row" style={{ marginTop: 8 }}>
            <span className="muted" style={{ fontSize: 11 }}>no api key? export the clean clip above and drop it into:</span>
            <a className="btn sm" href="https://elevenlabs.io/app/voice-library" target="_blank" rel="noreferrer">
              voice library ↗
            </a>
            <a className="btn sm" href="https://elevenlabs.io/speech-classifier" target="_blank" rel="noreferrer">
              speech classifier ↗
            </a>
          </div>
        )}

        {matchBusy && (
          <div style={{ marginTop: 12 }}>
            <div className="muted" style={{ fontSize: 11.5, marginBottom: 6 }}>
              1. extracting {durationSec}s clip → 2. {isolateAudio ? "isolating vocals → " : ""}3. transcribing exact words → 4. multi-pass ElevenLabs voice search...
            </div>
            <div className="progress indeterminate">
              <div />
            </div>
          </div>
        )}

        {error && (
          <div className="section lib-error" style={{ marginTop: 12, marginBottom: 0 }}>
            {error}
          </div>
        )}

        {/* Automated A/B Comparison Results */}
        {result && (
          <>
            <div className="voice-steps">
              {result.stepsRun.map((step, idx) => (
                <span key={idx} className="voice-step-pill">
                  ✓ {step}
                </span>
              ))}
            </div>

            {/* Original Clip + Editable Transcribed Words */}
            <div className="voice-ab-box">
              <div className="voice-ab-head">
                <span>
                  original video audio ({formatDuration(result.startSec)} – {formatDuration(result.startSec + result.clipDurationSec)})
                </span>
                {result.languageCode && <span className="lib-badge">{result.languageCode}</span>}
              </div>
              <audio className="voice-audio" controls src={`${API_BASE}${result.sampleUrl}`} />

              <label className="modal-field" style={{ marginTop: 4 }}>
                <span>exact words transcribed on this timeframe (edit to re-audition any voice below)</span>
                <textarea
                  className="voice-transcript-input"
                  value={transcriptDraft}
                  placeholder="type or paste the words spoken in this clip to relay through candidate voices..."
                  onChange={(e) => setTranscriptDraft(e.target.value)}
                />
              </label>

              {result.voices.length > 0 && transcriptDraft.trim() && (
                <div className="voice-free-row">
                  <button
                    type="button"
                    className="btn sm primary"
                    onClick={() => void auditionTop(result.voices.slice(0, 3).map((v) => v.voiceId), transcriptDraft)}
                  >
                    re-audition top 3 with these words
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void auditionTop(result.voices.map((v) => v.voiceId), transcriptDraft)}
                  >
                    audition all {result.voices.length}
                  </button>
                </div>
              )}
            </div>

            {/* Candidate ElevenLabs Voices */}
            <div className="voice-results">
              {result.voices.length === 0 ? (
                <div className="empty-state" style={{ padding: "20px 10px" }}>
                  no matching library voices found for this segment. try another 15s spot with clearer solo speech.
                </div>
              ) : (
                result.voices.map((v, idx) => {
                  const auditionUrl = auditionUrls[v.voiceId];
                  const isAuditioning = Boolean(auditionBusy[v.voiceId]);
                  const aErr = auditionErr[v.voiceId];

                  return (
                    <div key={v.voiceId} className={`voice-match-item${v.matchTier === "strict" ? " strict" : ""}`}>
                      <div className="voice-match-top">
                        <div style={{ minWidth: 0 }}>
                          <div className="voice-match-title-row">
                            <span className="voice-match-name">
                              #{idx + 1} {v.name}
                            </span>
                            {v.matchTier === "strict" && <span className="lib-badge lowres">strong match</span>}
                            {v.category && <span className="lib-badge">{v.category}</span>}
                          </div>
                          <div className="voice-match-id">
                            voice_id: <code>{v.voiceId}</code>
                          </div>
                          <div className="lib-meta" style={{ marginTop: 4 }}>
                            {v.gender && <span>{v.gender}</span>}
                            {v.accent && <span>{v.accent}</span>}
                            {v.age && <span>{v.age}</span>}
                            {v.useCase && <span>{v.useCase}</span>}
                          </div>
                        </div>

                        <div className="voice-match-actions">
                          <button
                            type="button"
                            className="btn sm primary"
                            disabled={isAuditioning || !transcriptDraft.trim()}
                            onClick={() => void runAudition(v.voiceId, transcriptDraft)}
                          >
                            {isAuditioning ? "speaking..." : auditionUrl ? "re-speak" : "say same words"}
                          </button>
                          <button type="button" className="btn sm" onClick={() => void copyVoiceId(v.voiceId)}>
                            {copiedId === v.voiceId ? "copied!" : "copy id"}
                          </button>
                          <a
                            className="btn sm"
                            href={`https://elevenlabs.io/app/voice-library?search=${encodeURIComponent(v.name)}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            open ↗
                          </a>
                        </div>
                      </div>

                      {v.description && <div className="voice-match-desc">{v.description}</div>}

                      {isAuditioning && (
                        <div className="progress indeterminate">
                          <div />
                        </div>
                      )}

                      {aErr && <div className="muted" style={{ fontSize: 11, color: "var(--danger)" }}>{aErr}</div>}

                      {v.previewUrl && (
                        <div className="voice-preview">
                          <span className="voice-details-summary">
                            <b>{v.name.split(" - ")[0]}</b> · real voice (their own elevenlabs sample)
                          </span>
                          <audio className="voice-audio" controls preload="none" src={v.previewUrl} />
                        </div>
                      )}

                      {auditionUrl && (
                        <div className={`voice-audition-box${standIns[v.voiceId] ? " stand-in" : ""}`}>
                          <div className="voice-audition-label">
                            {standIns[v.voiceId] ? (
                              <span>
                                <span className="lib-badge">stand-in</span> your words, read by <b>{standIns[v.voiceId].name.split(" - ")[0]}</b> on
                                behalf of {v.name.split(" - ")[0]}. {v.name.split(" - ")[0]} is a library voice, and ElevenLabs' free plan won't let it
                                speak through the api, so the closest free voice reads it instead.
                              </span>
                            ) : (
                              <span>
                                your words, spoken by <b>{v.name.split(" - ")[0]}</b>
                              </span>
                            )}
                            <span>compare vs original ↑</span>
                          </div>
                          <audio className="voice-audio" controls src={auditionUrl} />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
