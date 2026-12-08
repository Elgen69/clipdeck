# Deterministic Suggestions & Floating Discovery Rail

What makes our app distinct from plain link-box downloaders: whenever a user pastes a link or watches a video, a sleek **floating column of rectangular hover-expand cards** along the side suggests related downloadable media using **100% deterministic, zero-AI-quota per-platform algorithms** plus optional anonymous public popularity signals.

---

## 1. Per-Platform Deterministic Providers

| Platform | Deterministic Query Strategy | Status |
|---|---|---|
| **Dailymotion** | Public CORS-enabled Data API: `https://api.dailymotion.com/video/{id}/related?fields=id,title,thumbnail_360_url,duration,views_total,owner.screenname&limit=10` (auto-detects ID from `sourceUrl`, `extractorId`, or `[x...]` in filename). | **Shipped** (`suggestionsEngine.ts`) |
| **Local Library** | Stopword-filtered title token Jaccard overlap + same-platform / same-uploader + series episode continuity (`Part N+1`, `Ep N+1`). | **Shipped** (`suggestionsEngine.ts`) |
| **YouTube** *(backend)* | Direct curlable Innertube JSON `POST https://www.youtube.com/youtubei/v1/next` (`clientName: "WEB"`, `videoId`) — returns ~20 real Watch Next sidebar videos in ~300ms (zero API key, zero `yt-dlp` spawn; parses both `lockupViewModel` and `compactVideoRenderer`), cached 15 min. | Verified live; ready for `GET /api/suggestions` |
| **SoundCloud / Vimeo / TikTok** *(backend)* | Platform public related/search endpoints or `yt-dlp` flat search (`scsearch`, uploader playlist), cached 15 min. | Planned (`GET /api/suggestions`) |
| **Community Renowned** *(public mode)* | Aggregate anonymous download counts (privacy-preserving `(platform, normalized_id) -> count` table, no user tracking) boosting genuinely popular downloadable items. | Planned (`APP_MODE=public`) |
| **Optional Vector DB** | When `VECTOR_DB_PROVIDER != none`, blends cosine-similarity nearest neighbors from user's own catalog. | Planned (`VectorIndexProvider`) |

---

## 2. Deterministic Ranking Formula (`scoreCandidate`)

Every candidate is scored transparently with zero LLM calls:
- **Series / Episode continuity (`+0.42`):** Matches next episode/part (`Ep N+1`, `Part N+1`) with ≥20% title token overlap.
- **Same creator / channel (`+0.25`):** Matches `uploader` / `owner`.
- **Title keyword overlap (`+0.25 × Jaccard`):** Stopword-filtered token similarity.
- **Platform / community popularity (`+0.15 × log10(views)`):** Surfaces renowned videos users actually watch/download.
- **Library presence (`+0.05`):** Marks already-downloaded matches with an `"in library"` badge and instant **`play now`** button.

---

## 3. Floating Rectangular Side-Card UX (`SuggestionRail.tsx`)

- Lives along the right edge of the Player stage (and planned for the Save screen right after pasting a URL).
- **Compact at rest:** Translucent frosted-glass mini rectangular cards (`196px`) that fade quietly during idle playback so the video stays unobstructed.
- **Hover / Peek:** Smoothly glides out (`268px`) to reveal full title, thumbnail + duration, match badge (`next part`, `same channel`, `popular`, `in library`, `related`), and 1-click **`save`** (queues immediately via `POST /`) or **`play now`**.
- **Always optional:** Toggleable via **`G`** key, bottom bar **`cards`** button, or Settings (`showSuggestions`), persisted in `localStorage`.

---

## 4. Planned Backend Endpoint (`GET /api/suggestions`)

```text
GET /api/suggestions?url=<encoded>&platform=<name>&title=<encoded>&limit=8
→ 200 OK { "items": SuggestionItem[] }
```
- Cached in memory (TTL 15 min) per `(platform, id)` so public traffic doesn't spam upstream platforms.
- Frontend `SuggestionRail` can query `/api/suggestions` first and merge with the browser-direct Dailymotion + local library engine.
