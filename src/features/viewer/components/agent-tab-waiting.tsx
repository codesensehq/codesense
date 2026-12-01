// SPDX-License-Identifier: MIT
/**
 * The mark an agent's tab carries while the agent waits on the person: a "?" in the needs tone
 * after its name, and "waiting for you" in its accessible name. A bar that has room for only some
 * of its tabs keeps a waiting one among them (`tile-tab-bar.tsx`), so its faces-only form still
 * shows it.
 */
import { useMemo } from "react";

import { tileKindOf } from "@/shared/tiling/tile-kinds";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

import { useWaitingAgentKeys } from "../lib/agent-waiting";
import type { TileTab } from "./tile-tab-bar";
import type { TileTabsView } from "./tile-tab-frame";

const waitingMark = (
  <span
    data-tile-tab-waiting=""
    aria-hidden
    className="flex h-3 w-3 items-center justify-center rounded-full bg-[var(--cs-status-needs)] text-[0.55rem] leading-none font-bold text-background"
  >
    ?
  </span>
);

/** `face` marked as waiting on the person. */
export function waitingTabFace(face: TileTab): TileTab {
  return { ...face, waiting: true, badge: waitingMark };
}

/** `view` with its waiting agents' tabs marked. The same view while none waits; a new one only
 *  when which tabs wait changes, so an item about an agent no tab holds redraws no bar. */
export function useWaitingTabMarks(view: TileTabsView, cells: CellTabsMap): TileTabsView {
  const agents = useMemo(
    () => [...cells.values()].flatMap(({ keys }) => keys.filter((k) => tileKindOf(k) === "agent")),
    [cells],
  );
  const waiting = useWaitingAgentKeys(agents);
  return useMemo(() => {
    if (waiting.length === 0) return view;
    const marked = new Set(waiting);
    return {
      ...view,
      describe: (key) => {
        const face = view.describe(key);
        return marked.has(key) ? waitingTabFace(face) : face;
      },
    };
  }, [view, waiting]);
}
