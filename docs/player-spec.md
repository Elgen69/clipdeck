# Custom Video Player Specification

Designed to fix standard player limitations (rigid `+30s` skips, no fine speed control, awkward vertical video scaling) while staying minimal and distraction-free.

---

## 1. Tiny Video Speed Controller Corner Pill
- Positioned top-left by default; **draggable anywhere** on the video stage (position persisted in user preferences / `localStorage`).
- Shows current speed in tabular numerals (`1.0`).
- **Hover / Focus:** Reveals `-`, `+`, and skip-interval selector pills (`5s`, `10s`, `15s`, `30s`).
- **Click speed number:** Resets speed to `1.0x`.
- **Keyboard:**
  - `A` — Decrease speed (min `0.2x`; adaptive `0.1x` ≤3x, `0.5x` 3–8x, `1.0x` 8–16x; `Shift+A` ±1.0x)
  - `D` — Increase speed (max `16.0x`; adaptive `0.1x` ≤3x, `0.5x` 3–8x, `1.0x` 8–16x; `Shift+D` ±1.0x)
  - `S` or `R` — Reset speed to `1.0x`
  - `V` — Toggle visibility of the speed pill

---

## 2. Bottom Control Bar
- **Scrubber:** Full-width seek bar with hover timestamp preview tooltip and instant drag scrubbing.
- **Left cluster:**
  - `Play / Pause`
  - `◀ {skip}s` / `{skip}s ▶` buttons dynamically synced to the selected skip option (`5s`, `10s`, `15s`, `30s`)
  - Current time / total duration (`0:00 / 50:06`)
- **Right cluster:**
  - **Audio:** `▼` down, clickable `%` / `Muted` toggle, volume slider (`0–100%`), `▲` up
  - **Zoom & Pan:** `-` zoom out, clickable `%` recenter/reset button (`100%`), `+` zoom in
  - `PiP` (Picture-in-Picture float)
  - `Library / Open`
  - `Fullscreen`
- Auto-hides smoothly after 2.2s of mouse inactivity while playing; always stays visible on hover or pause.

---

## 3. Zoom, Pan & Viewport Scaling
- Fits both portrait (`9:16` Shorts/Reels/Dailymotion vertical dramas) and landscape (`16:9`) cleanly inside the viewport at `100%`.
- **Zoom:** `30%` – `300%` via mouse wheel, `-`/`+` buttons, or `-`/`=` keys.
- **Moveable / Pan:** Click and drag the video anywhere on screen (`>4px` drag threshold distinguishes pan from click-to-play/pause).
- **Recenter:** Press `0` or click the `%` reset button to snap back to `100%` centered.

---

## 4. Full Keyboard Map
| Key | Action |
|---|---|
| `A` / `D` | Speed `-0.1x` / `+0.1x` (`0.5x` – `2.0x`) |
| `S` / `R` | Reset speed to `1.0x` |
| `←` / `→` | Seek `-skip` / `+skip` (`5s`, `10s`, `15s`, or `30s`) |
| `↑` / `↓` | Volume `+5%` / `-5%` |
| `M` | Mute / unmute |
| `-` / `+` | Zoom out / in (`30%` – `300%`) |
| `0` | Reset zoom & recenter video |
| `V` | Show / hide speed corner pill |
| `Space` / `K` | Play / pause |
| `F` | Toggle fullscreen |

---

## 5. Persistence
- Remembers playback position per media ID/filename (resumes automatically if >5s in and not at the very end).
- Remembers speed, skip interval, volume, and VSC pill coordinates.
