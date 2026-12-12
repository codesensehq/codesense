// SPDX-License-Identifier: MIT
import { flushAll } from "./frame-lifecycle";
import { flushGroupCommits } from "@/shared/stores/layout-store-client";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { flushAllTiles } from "@/features/viewer/lib/tile-save-flush";

/** Both native quit routes share one deadline, including layout, group-file, note and file tile
 *  writes. */
export async function flushBeforeQuit(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([
      flushAll(500),
      useViewerStore.getState().flushPersist(),
      useViewerStore.getState().flushNotes(),
      flushGroupCommits(),
      flushAllTiles(),
    ]),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, 500);
    }),
  ]);
  clearTimeout(timer);
}
