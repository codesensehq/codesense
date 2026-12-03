// SPDX-License-Identifier: MIT
/**
 * The mark a tab carries after an agent's `tile_open` added it: "added by <agent>" in its
 * accessible name, one pulse, and an accent dot when it opened out of view, until the person
 * touches its tile (`tile-tab-frame.tsx`). Read per bar from `agent-opens-store`, so an open
 * redraws only the bar that holds the tab, and never a body.
 */
import { useCallback } from "react";

import { useAgentOpensOf } from "@/features/groups/agent-opens-store";

import type { TileTab } from "./tile-tab-bar";

/** Marks the faces of `keys` (one bar's tabs) that an agent added and the person has not touched. */
export function useAgentOpenTabMark(keys: readonly string[]): (face: TileTab) => TileTab {
  const opens = useAgentOpensOf(keys);
  return useCallback(
    (face: TileTab) => {
      const open = opens[keys.indexOf(face.key)];
      if (!open) return face;
      return {
        ...face,
        addedBy: { agent: open.agent, background: open.landing === "backgroundTab" },
      };
    },
    // `opens` is new on every change to a mark of `keys`, which are the bar's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [opens, keys.join("\n")],
  );
}
