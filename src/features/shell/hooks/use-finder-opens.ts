// SPDX-License-Identifier: MIT
/**
 * Files the person opens with CodeSense from Finder ("Open With", or a file dropped on the Dock
 * icon) open as tiles. The app queues them (`take_finder_opens`) and nudges the main window
 * (`files:finder-opened`); the queue is read on start too, for files that opened the app.
 */
import { useEffect } from "react";

import { openPersonFile } from "@/features/viewer/lib/open-person-file";
import { currentWebviewWindow } from "@/shared/lib/current-window";
import { takeFinderOpens } from "@/tauri/commands";

export const FINDER_OPENS_EVENT = "files:finder-opened";

/** Opens every file Finder has queued. */
export async function openFinderOpens(): Promise<void> {
  for (const path of await takeFinderOpens()) await openPersonFile(path);
}

/** Opens Finder's files now and whenever it opens more. Mount once, in the main window. */
export function useFinderOpens(): void {
  useEffect(() => {
    void openFinderOpens().catch(() => {});
    const unlisten = currentWebviewWindow().listen(FINDER_OPENS_EVENT, () => {
      void openFinderOpens().catch(() => {});
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);
}
