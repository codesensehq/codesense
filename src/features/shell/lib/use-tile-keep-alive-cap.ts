// SPDX-License-Identifier: MIT
/**
 * The tile host's hidden-body cap: `tileKeepAliveMaxHidden` (10), halved to 5 while the renderer
 * watchdog reports the renderer over its memory ceiling, and 10 again when that clears. Only with
 * the tiles flag on does it listen; with it off the cap stays 10 and no listener exists. The
 * change re-renders the host, never a body: the host only evicts hidden bodies to the new cap.
 */
import { useEffect, useState } from "react";

import { subscribeRendererMemoryPressure } from "@/shared/lib/tauri-listeners";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { tileKeepAliveCap } from "@/shared/tiling/tile-keep-alive";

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
  return tileKeepAliveCap(underPressure);
}
