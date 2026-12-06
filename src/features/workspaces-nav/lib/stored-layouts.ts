// SPDX-License-Identifier: MIT
/**
 * The layouts of workspaces no area shows, read from their own group files for the Workspaces
 * list. A row reads its file when it opens (or a search needs its tiles); the last read is kept
 * so a reopened row shows it while the file is read again. Reading puts nothing in the window's
 * layouts.
 */
import { create } from "zustand";

import { logger } from "@/shared/lib/logger";
import {
  heldElsewhere,
  peekWorkspaceLayout,
  type SavedTabs,
} from "@/shared/stores/layout-store-client";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";

export type StoredLayout =
  | { status: "loading" }
  | { status: "error" }
  | {
      status: "ready";
      tree: MosaicNode | null;
      tabs: ReadonlyMap<string, SavedTabs>;
      minimized: readonly Extract<ClosedEntry, { kind: "tile" }>[];
    };

interface StoredLayoutsState {
  /** Each workspace's last read, by its layout key. */
  byKey: Readonly<Record<string, StoredLayout>>;
}

export const useStoredLayouts = create<StoredLayoutsState>(() => ({ byKey: {} }));

const reading = new Set<string>();

const put = (key: string, layout: StoredLayout) =>
  useStoredLayouts.setState((s) => ({ byKey: { ...s.byKey, [key]: layout } }));

/** Reads workspace `workspaceId`'s file, `key` its layout key. With `refresh` false a workspace
 *  already read is left as it is. */
export function loadStoredLayout(key: string, workspaceId: string, refresh = true): void {
  if (reading.has(key)) return;
  if (!refresh && useStoredLayouts.getState().byKey[key]) return;
  reading.add(key);
  // A read that is only a refresh keeps showing the last one.
  if (!useStoredLayouts.getState().byKey[key]) put(key, { status: "loading" });
  void peekWorkspaceLayout(key, workspaceId, heldElsewhere(useViewerStore.getState(), key))
    .then((read) => put(key, { status: "ready", ...read }))
    .catch((error: unknown) => {
      logger.warn("workspaces-list", `a layout could not be read: ${String(error)}`);
      put(key, { status: "error" });
    })
    .finally(() => reading.delete(key));
}

export function resetStoredLayoutsForTests(): void {
  reading.clear();
  useStoredLayouts.setState({ byKey: {} });
}
