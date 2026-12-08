import { useSyncExternalStore } from "react";

export interface Route {
  name: "save" | "feed" | "remux" | "upscale" | "library" | "player" | "settings" | "donate" | "updates" | "about";
  param: string | null;
}

const NAMES = new Set<Route["name"]>(["feed", "remux", "upscale", "library", "player", "settings", "donate", "updates", "about"]);

function parse(hash: string): Route {
  const [first = "", second = null] = hash.replace(/^#\/?/, "").split("/");
  if (NAMES.has(first as Route["name"])) return { name: first as Route["name"], param: second ? decodeURIComponent(second) : null };
  return { name: "save", param: null };
}

let current = parse(location.hash);
const listeners = new Set<() => void>();
window.addEventListener("hashchange", () => {
  current = parse(location.hash);
  listeners.forEach((l) => l());
});

export function useRoute(): Route {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

export function navigate(path: string) {
  location.hash = path.startsWith("#") ? path : `#${path}`;
}

export const hrefFor = (path: string) => `#${path}`;
