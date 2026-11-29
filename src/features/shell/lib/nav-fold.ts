// SPDX-License-Identifier: MIT
/**
 * The nav fold for the tiles' width floor. The width solver only says the nav must collapse; this
 * collapses it with the person's own setter (`setNavCollapsed`, which persists) and remembers, in
 * memory only, that it did. On widening it reopens the nav, unless the person toggled it since:
 * their toggle wins. A nav the person collapsed is theirs and is never reopened here.
 */
import { useViewerStore } from "@/shared/stores/viewer-store";

export interface NavFold {
  /** The tiles need the nav's width (true), or no longer do (false). */
  fold(collapse: boolean): void;
  /** The nav is collapsed because this fold collapsed it. */
  folded(): boolean;
  dispose(): void;
}

export function createNavFold(teamKey: string): NavFold {
  const collapsedNow = () => useViewerStore.getState().navCollapsed[teamKey] ?? false;
  let folded = false;
  let writing = false;
  const write = (collapsed: boolean) => {
    writing = true;
    try {
      useViewerStore.getState().setNavCollapsed(teamKey, collapsed);
    } finally {
      writing = false;
    }
  };
  // Any other write to this team's nav is the person's.
  let last = collapsedNow();
  const stop = useViewerStore.subscribe((state) => {
    const now = state.navCollapsed[teamKey] ?? false;
    if (now === last) return;
    last = now;
    if (!writing) folded = false;
  });
  return {
    fold(collapse) {
      if (collapse) {
        if (folded || collapsedNow()) return;
        write(true);
        folded = true;
      } else if (folded) {
        folded = false;
        if (collapsedNow()) write(false);
      }
    },
    folded: () => folded,
    dispose: stop,
  };
}
