# Feature Map

Canonical names for every screen, dialog and panel, so people and agents talk about the same thing. Routes are hash routes defined in `apps/web/src/lib/router.ts`. Update this map whenever a route or user flow changes; `pnpm scaffold:feature` appends a row for you.

## Dialogs and panels

| Name | File | Opened from |
| --- | --- | --- |
| Queue panel | `features/queue/QueuePanel.tsx` (state in `QueueContext.tsx`) | Queue button, every page |
| Enhance dialog | `features/enhance/EnhanceDialog.tsx` | Library, Player |
| Voice Detective dialog | `features/voice/VoiceMatchDialog.tsx` | Library, Player |
| Local file modal | `features/library/LocalFileModal.tsx` | Library, Remux (drop a PC file) |
| Suggestion rail | `features/player/SuggestionRail.tsx` | Player |
| Discover | `features/discover/Discover.tsx` | Home (Save) |

Dialogs never close on an outside click; only the close button or Esc closes them, and they ask first when work is in flight.

## Routes

| Route | Page | File | Notes |
| --- | --- | --- | --- |
| `#/` | Save (home, downloader) | `features/downloader/SavePage.tsx` | Paste a link, pick options, queue a download; Discover below |
| `#/feed` | Feed | `features/discover/FeedPage.tsx` | Account-free previews streamed through the API |
| `#/library` | Library | `features/library/LibraryPage.tsx` | Saved media, import local files |
| `#/player/:mediaId` | Player | `features/player/PlayerPage.tsx` | Keyboard-first player, spec in [`player-spec.md`](player-spec.md) |
| `#/upscale/:url?` | Upscale | `features/upscale/UpscalePage.tsx` | In-browser AI upscaler (WebGPU), lazy-loaded |
| `#/remux` | Remux | `features/remux/RemuxPage.tsx` | Fix fragmented MP4s |
| `#/settings/:tab?` | Settings | `features/settings/SettingsPage.tsx` | Tabs: appearance, video, audio, metadata, advanced |
| `#/donate` | Donate | `features/info/DonatePage.tsx` | |
| `#/updates` | Updates | `features/info/UpdatesPage.tsx` | |
| `#/about` | About | `features/info/AboutPage.tsx` | |
