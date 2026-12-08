import { useEffect, useState } from "react";
import type { MediaItem } from "@vpd/shared";
import { listMedia } from "../../lib/api";
import { useInstance } from "../../lib/instance";

export function useLibrary(): MediaItem[] {
  const { library: enabled } = useInstance();
  const [items, setItems] = useState<MediaItem[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () => listMedia().then((l) => alive && setItems(l)).catch(() => {});
    load();
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
    };
  }, [enabled]);
  return items;
}
