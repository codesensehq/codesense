// SPDX-License-Identifier: MIT
/**
 * The tile host's hidden-body cap: `tileKeepAliveMaxHidden` (10), halved to 5 while the renderer
 * watchdog reports the renderer over its memory ceiling, and 10 again when that clears. Only with
 * the tiles flag on does it listen; with it off the cap stays 10 and no listener exists. The
 * change re-renders the host, never a body: the host only evicts hidden bodies to the new cap.
 *
 * A visible body is never evicted. A hidden one the cap let go reloads when it shows again, and
 * the status line says so, so a dashboard or file that started over never does so silently. A
 * terminal reattaches to its session, so it says nothing.
 */
import { useEffect, useState } from "react";

import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { subscribeRendererMemoryPressure } from "@/shared/lib/tauri-listeners";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { onEvictedReload, tileKeepAliveCap } from "@/shared/tiling/tile-keep-alive";

/** The status line for a body that mounted again after the cap evicted it; none for a terminal
 *  or a workspace leaf, which reattach. */
export function sayEvictedReload(key: string): void {
  const kind = tileKindOf(key);
  if (kind === null || kind === "agent" || kind === "shell") return;
  postStatusLine({
    key: `tile-reloaded:${key}`,
    kind: "info",
    text: `Reloaded ${tabFaceOfKey(key).name}: it was unloaded while hidden, to save memory.`,
  });
}

export function useTileKeepAliveCap(): number {
  const [underPressure, setUnderPressure] = useState(false);
  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    void (async () => {
      if (!(await tilesEnabled()) || !live) return;
      off = subscribeRendererMemoryPressure(setUnderPressure);
    })();
    return () => {
      live = false;
      off?.();
    };
  }, []);
  useEffect(() => onEvictedReload(sayEvictedReload), []);
  return tileKeepAliveCap(underPressure);
}
