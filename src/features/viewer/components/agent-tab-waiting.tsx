// SPDX-License-Identifier: MIT
/**
 * The mark an agent's tab carries while the agent waits on the person: a "?" in the needs tone
 * after its name, and "waiting for you" in its accessible name. A bar that has room for only some
 * of its tabs keeps a waiting one among them (`tile-tab-bar.tsx`), so its faces-only form still
 * shows it.
 */
import { useCallback } from "react";

import { useWaitingAgentKeys } from "../lib/agent-waiting";
import type { TileTab } from "./tile-tab-bar";

/** The "?" itself: after a waiting tab's name, and on its row when it is folded into +N. */
export const waitingMark = (
  <span
    data-tile-tab-waiting=""
    aria-hidden
    className="flex h-3 w-3 items-center justify-center rounded-full bg-[var(--cs-status-needs)] text-[0.55rem] leading-none font-bold text-background"
  >
    ?
  </span>
);

/** `face` marked as waiting on the person. */
function waitingTabFace(face: TileTab): TileTab {
  return { ...face, waiting: true, badge: waitingMark };
}

/** Marks the faces of `keys` (one bar's tabs) whose agent waits on the person. Read per bar, so
 *  an agent's waiting redraws only the bars that hold its tab, and never a body. */
export function useWaitingTabMark(keys: readonly string[]): (face: TileTab) => TileTab {
  const waiting = useWaitingAgentKeys(keys);
  return useCallback(
    (face: TileTab) => (waiting.includes(face.key) ? waitingTabFace(face) : face),
    [waiting],
  );
}
