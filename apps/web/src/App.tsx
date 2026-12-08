import { lazy, Suspense } from "react";
import { Sidebar } from "./components/Sidebar";
import SavePage from "./features/downloader/SavePage";
import AboutPage from "./features/info/AboutPage";
import DonatePage from "./features/info/DonatePage";
import UpdatesPage from "./features/info/UpdatesPage";
import LibraryPage from "./features/library/LibraryPage";
import PlayerPage from "./features/player/PlayerPage";
import { QueueProvider } from "./features/queue/QueueContext";
import { QueueButton } from "./features/queue/QueuePanel";
import RemuxPage from "./features/remux/RemuxPage";
import SettingsPage from "./features/settings/SettingsPage";
import { useRoute } from "./lib/router";

const UpscalePage = lazy(() => import("./features/upscale/UpscalePage"));
const FeedPage = lazy(() => import("./features/discover/FeedPage"));

export default function App() {
  const route = useRoute();

  let page;
  switch (route.name) {
    case "feed":
      page = (
        <Suspense fallback={null}>
          <FeedPage key={route.param ?? "for-you"} mode={route.param} />
        </Suspense>
      );
      break;
    case "remux":
      page = <RemuxPage />;
      break;
    case "upscale":
      page = (
        <Suspense fallback={<div className="page empty-state">loading the upscaler…</div>}>
          <UpscalePage key={route.param ?? "none"} src={route.param} />
        </Suspense>
      );
      break;
    case "library":
      page = <LibraryPage />;
      break;
    case "player":
      page = <PlayerPage key={route.param ?? "none"} mediaId={route.param} />;
      break;
    case "settings":
      page = <SettingsPage tab={route.param} />;
      break;
    case "donate":
      page = <DonatePage />;
      break;
    case "updates":
      page = <UpdatesPage />;
      break;
    case "about":
      page = <AboutPage />;
      break;
    default:
      page = <SavePage />;
  }

  return (
    <QueueProvider>
      <div className="shell">
        <Sidebar route={route} />
        <main className="main" data-route={route.name}>
          {page}
          {route.name !== "player" && <QueueButton />}
        </main>
      </div>
    </QueueProvider>
  );
}
