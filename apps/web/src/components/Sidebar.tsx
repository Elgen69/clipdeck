import type { ReactNode } from "react";
import { useInstance } from "../lib/instance";
import { hrefFor, type Route } from "../lib/router";
import { IconHeart, IconInfo, IconLibrary, IconRemux, IconSave, IconSettings, IconSpark, IconUpscale, Logo } from "./icons";

interface Item {
  route: Route["name"];
  path: string;
  label: string;
  icon: ReactNode;
  badge?: string;
}

const TOP: Item[] = [
  { route: "save", path: "/", label: "save", icon: <IconSave /> },
  { route: "remux", path: "/remux", label: "remux", icon: <IconRemux />, badge: "β" },
  { route: "upscale", path: "/upscale", label: "upscale", icon: <IconUpscale />, badge: "AI" },
  { route: "library", path: "/library", label: "library", icon: <IconLibrary /> },
];

const BOTTOM: Item[] = [
  { route: "settings", path: "/settings", label: "settings", icon: <IconSettings /> },
  { route: "donate", path: "/donate", label: "donate", icon: <IconHeart /> },
  { route: "updates", path: "/updates", label: "updates", icon: <IconSpark /> },
  { route: "about", path: "/about", label: "about", icon: <IconInfo /> },
];

export function Sidebar({ route }: { route: Route }) {
  const { library } = useInstance();
  const active = route.name === "player" ? "library" : route.name;
  const render = (item: Item) => (
    <a key={item.route} href={hrefFor(item.path)} className={`nav-item${active === item.route ? " active" : ""}`}>
      {item.icon}
      <span>{item.label}</span>
      {item.badge && <span className="nav-badge">{item.badge}</span>}
    </a>
  );
  return (
    <nav className="sidebar" aria-label="main">
      <a className="sidebar-logo" href={hrefFor("/")} aria-label="home">
        <Logo />
      </a>
      {TOP.filter((i) => library || i.route !== "library").map(render)}
      <div className="sidebar-spacer" />
      {BOTTOM.map(render)}
    </nav>
  );
}
