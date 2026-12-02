// SPDX-License-Identifier: MIT
/**
 * The mark an agent's tab carries while its tile shows a problem: the failed mark for an agent
 * that crashed, the offline mark while its machine is offline, after its name, and the state in
 * its accessible name. An agent whose session is still listed (offline included) wears that
 * session's status mark on its face (`agent-tab-face.tsx`), so its tab gets the words alone; the
 * tab draws the mark itself once the session has exited. With the tile problems flag off, no tab
 * is marked.
 */
import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { StatusMark } from "@/shared/components/status-mark";
import { MARK_WORDS } from "@/shared/lib/status-mark";

import { useAgentTabMarks } from "../lib/agent-tile-problem";
import { runningSessionOfAgentKey } from "../lib/session-of-agent-key";
import { useTileProblemsFlag } from "../lib/tile-problems-flag";
import type { TileTab } from "./tile-tab-bar";

const NONE: readonly string[] = [];

/** Marks the faces of `keys` (one bar's tabs) whose agent crashed or whose machine is offline. */
export function useProblemTabMark(keys: readonly string[]): (face: TileTab) => TileTab {
  const on = useTileProblemsFlag();
  // With the flag off it reads no keys, so its stores' updates cost the bar nothing.
  const read = on ? keys : NONE;
  const marks = useAgentTabMarks(read);
  // Whether each tab's face draws its session's mark: while the session is listed and not exited.
  const faceMarked = useInboxSessionsStore(
    useShallow((s) => read.map((key) => runningSessionOfAgentKey(key, s.sessions) !== null)),
  );
  const byKey = marks
    .map((mark, i) => (mark ? `${keys[i]}\n${mark}\n${faceMarked[i]}` : ""))
    .join("\n\n");
  return useCallback(
    (face: TileTab) => {
      const i = keys.indexOf(face.key);
      const mark = on ? (marks[i] ?? null) : null;
      if (!mark) return face;
      return {
        ...face,
        fullName: `${face.fullName ?? face.name}, ${MARK_WORDS[mark].toLowerCase()}`,
        problem: mark,
        badge: faceMarked[i] ? (
          face.badge
        ) : (
          <StatusMark mark={mark} size="sm" data-tile-tab-problem={mark} />
        ),
      };
    },
    // `byKey` stands for `keys`, `marks` and `faceMarked`, which are new arrays on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [on, byKey],
  );
}
