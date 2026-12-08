# Runbook: driving the owner's own browser (Opera GX) from an agent

Use this when a task needs the owner's logged-in browser, for example creating an API key. The owner has to allow it each
time: they turn on remote debugging and click **Allow** when the browser asks. Never read or list tabs unrelated to the task.

## Connect (about 1 minute)
1. The owner turns on remote debugging in Opera GX (`opera://inspect` → remote debugging). The browser then listens on
   `127.0.0.1:9222`. **Gotcha:** with this toggle, `GET /json/version` and `/json/list` return **404 / empty**. Only the
   WebSocket works, and its path is in `%APPDATA%\Opera Software\Opera GX Stable\DevToolsActivePort` (line 1: port, line 2: path).
   Check: `Get-NetTCPConnection -State Listen -LocalPort 9222` should show the `opera.exe` PID.
2. Start the bridge in the background: `node scripts/browser/cdp-bridge.mjs`. The browser shows a one-time
   "allow remote debugging?" prompt, and the owner clicks Allow. The bridge keeps **one** connection open, so the prompt doesn't come back.
   Wait for `bridge on 127.0.0.1:9339`.
3. Drive it from `scripts/browser/` with `python cdp.py <cmd>`:
   - `tabs elevenlabs`: list only the tabs you need
   - `attach <targetId>`
   - `shot out.png`, then read the PNG to see the page
   - `eval "<js>"`
   - `clicktext "^continue$"`
   - `click x y`
   - `type "text"`
   - `nav <url>`
4. **When done, kill the bridge** (`Get-NetTCPConnection -LocalPort 9339 -State Listen` → `Stop-Process`), and remind the
   owner to switch remote debugging off.

## Gotchas
- **Use real mouse events.** Many React controls (Radix toggle groups, segmented buttons) ignore `element.click()`; use
  `cdp.py click`/`clicktext`, which dispatch real mouse events. Verify state afterwards with `eval` (look for `data-state="active"`).
- **Side sheets close on outside clicks.** Before clicking at coordinates, check the target is inside the sheet's
  `getBoundingClientRect()` and not under its sticky header or footer. A stray click closes the sheet and loses the form.
- **Legal attestations:** age checkboxes and terms. The auto-mode safety classifier blocks ticking them. They need the owner's
  explicit go-ahead in *manual* approval mode, or the owner clicks them themselves.
- **Secrets:** never print a key. Read it from the page and write it straight to `.env.local` in one script, printing it masked (`sk_10…5af5`).

---

# Runbook: ElevenLabs API key for the voice detective (done 2026-12-08)

1. Tab: `cdp.py tabs elevenlabs`. On a fresh account it sits on `/app/onboarding`.
2. Onboarding:
   - **Eleven Creative** is preselected → `clicktext "^continue$"`.
   - Profile page: name optional, language English; the **18+ checkbox** needs the owner (see above), then Continue.
   - Survey steps: `clicktext "^skip$"` until the path leaves `/app/onboarding`.
3. `nav https://elevenlabs.io/app/developers/api-keys` → `clicktext "^create key$"` opens a right-hand sheet.
4. Name it `Video Player & Downloader (local)` (focus the first input in `[role=dialog]`, then `type`).
5. **Least privilege.** Real-click only these; everything else stays *No Access*:
   - Text to Speech → **Access**
   - Speech to Text → **Access**
   - Audio Isolation → **Access**
   - Voices → **Read** (needed for `/v1/similar-voices` and the premade stand-in list)
6. Click the sheet's own **Create Key** (the last `Create Key` button inside `[role=dialog]`). The key is shown **once**, in an
   input in the dialog. Extract it with a regex `^sk_[A-Za-z0-9]{20,}$` and write `ELEVENLABS_API_KEY=` into `.env.local`.
7. Verify:
   - `GET https://api.elevenlabs.io/v1/voices` → 200
   - `GET /v1/user` → 401 (proves the key is restricted)
8. Reload the API so it reads `.env.local`: `touch apps/api/src/config.ts` (tsx watch restarts). `GET /api/voice/capabilities`
   should report `serverKeyConfigured: true`. A voice dialog that was already open must be reopened.

## ElevenLabs plan limits (facts, verified)
- **Free plan: library voices can't speak through the API**: `402 paid_plan_required` ("Free users cannot use library voices
  via the API"), even with credits left. Unadded library voices answer `404 voice_not_found`. `/v1/similar-voices` (the
  matching) works on free.
- The app handles it: `POST /api/voice/audition` falls back to the closest **premade** voice by labels (gender > accent > age >
  use case > description words) and returns `X-Voice-Stand-In`. The UI labels it and keeps the real candidate's library preview.
  On Starter or above the real voice speaks with no code change.
- Concurrency is about 2 requests on free, so the API queues TTS calls (2 at a time) and retries 429s. The UI auditions one voice at a time.
