// SPDX-License-Identifier: MIT
/**
 * The mark an agent's tab carries while its tile shows a problem: the failed mark for an agent
 * that crashed, the offline mark while its machine is offline, after its name, and the state in
 * its accessible name. With the tile problems flag off, no tab is marked.
 */
import { useCallback } from "react";

import { StatusMark } from "@/shared/components/status-mark";
import { MARK_WORDS } from "@/shared/lib/status-mark";

import { useAgentTabMarks } from "../lib/agent-tile-problem";
import { useTileProblemsFlag } from "../lib/tile-problems-flag";
import type { TileTab } from "./tile-tab-bar";

/** Marks the faces of `keys` (one bar's tabs) whose agent crashed or whose machine is offline. */
export function useProblemTabMark(keys: readonly string[]): (face: TileTab) => TileTab {
  const on = useTileProblemsFlag();
  const marks = useAgentTabMarks(keys);
  const byKey = marks.map((mark, i) => (mark ? `${keys[i]}\n${mark}` : "")).join("\n\n");
  return useCallback(
    (face: TileTab) => {
      const mark = on ? marks[keys.indexOf(face.key)] : null;
      if (!mark) return face;
      return {
        ...face,
        fullName: `${face.fullName ?? face.name}, ${MARK_WORDS[mark].toLowerCase()}`,
        badge: <StatusMark mark={mark} size="sm" data-tile-tab-problem={mark} />,
      };
    },
    // `byKey` stands for `keys` and `marks`, which are new arrays on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [on, byKey],
  );
}
