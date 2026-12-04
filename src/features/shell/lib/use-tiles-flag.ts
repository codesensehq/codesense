// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

import { readTileKeysFlag } from "@/features/viewer/lib/tile-key-actions";
import { isMainWindow } from "@/shared/lib/current-window";
import { tilesBottomSlotEnabled } from "@/shared/lib/tiles-bottom-slot";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { tilesMainWorkspaceEnabled } from "@/shared/lib/tiles-main-workspace";
import { tilesRightSlotEnabled } from "@/shared/lib/tiles-right-slot";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { readTileFlag } from "@/shared/tiling/hosted-frame";

/** The boot read a reader settled, and what it found: a reader mounted after it draws at once. */
let ready: { boot: Promise<boolean>; on: boolean } | null = null;

/**
 * Whether tiles are on this session; null until the boot value is read and, with it on, the
 * frame checks and the store have it. The one read of the flag the tile host and the terminal
 * section share: a remount after the read starts from its value, never from off.
 */
export function useTilesFlag(): boolean | null {
  const boot = tilesEnabled();
  const [on, setOn] = useState<boolean | null>(ready?.boot === boot ? ready.on : null);
  const applyLayout = useViewerStore((s) => s.applyLayout);
  useEffect(() => {
    if (on !== null) return;
    let live = true;
    void (async () => {
      const enabled = await tilesEnabled();
      // The bottom slot's setting, read beside the checks below; only `main` has a bottom. Its
      // own chain, so a slow settings read never holds tiles back. It never rejects, and it is the
      // store's, so it lands even if this host has gone.
      if (enabled && isMainWindow())
        void tilesBottomSlotEnabled().then((slot) => {
          if (slot) applyLayout({ kind: "bottomSlot", on: true });
        });
      // Main's slot setting, the same way; its readers also need the bottom slot (`isMainSlot`).
      if (enabled && isMainWindow())
        void tilesMainWorkspaceEnabled().then((slot) => {
          if (slot) applyLayout({ kind: "mainSlot", on: true });
        });
      // The right slot's setting, the same way; its readers also need the bottom slot.
      if (enabled && isMainWindow())
        void tilesRightSlotEnabled().then((slot) => {
          if (slot) applyLayout({ kind: "rightSlot", on: true });
        });
      // The frame checks read the same flag; they have it before any tile frame exists.
      if (enabled) await readTileFlag();
      // And the tile keys: no key reaches a tile before they know the flag.
      if (enabled) await readTileKeysFlag();
      // A tile's terminals leave the strip and tray only while tiles are on.
      if (enabled) applyLayout({ kind: "tiles", on: true });
      ready = { boot, on: enabled };
      if (live) setOn(enabled);
    })();
    return () => {
      live = false;
    };
  }, [on, boot, applyLayout]);
  return on;
}
