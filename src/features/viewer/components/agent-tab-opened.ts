// SPDX-License-Identifier: MIT
/**
 * The mark a tab carries after an agent's `tile_open` added it: "added by <agent>" in its
 * accessible name, one pulse, and the agent's face on the tab (an accent dot when the agent is
 * not in the roster), until the person touches its tile (`tile-tab-frame.tsx`). The tab is added
 * behind, never switched to. Read per bar from `agent-opens-store`, so an open
 * redraws only the bar that holds the tab, and never a body.
 */
import { useCallback } from "react";

import { useAgentOpensOf } from "@/features/groups/agent-opens-store";
import { useEqualSelector } from "@/shared/hooks/use-equal-selector";
import { structurallyEqual } from "@/shared/lib/structural-equal";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { resolveAgentFace, type AgentFace } from "../lib/agent-list-view";

import type { TileTab } from "./tile-tab-bar";

/** Marks the faces of `keys` (one bar's tabs) that an agent added and the person has not touched. */
export function useAgentOpenTabMark(keys: readonly string[]): (face: TileTab) => TileTab {
  const opens = useAgentOpensOf(keys);
  // Each marking agent's face, from the roster: only these, so another agent's change redraws no bar.
  const faces = useAgentListProjectionStore(
    useEqualSelector(
      (s) => opens.map((open) => (open ? faceOfAgent(s.sessions, open.agent) : null)),
      structurallyEqual,
    ),
  );
  return useCallback(
    (face: TileTab) => {
      const at = keys.indexOf(face.key);
      const open = opens[at];
      if (!open) return face;
      return {
        ...face,
        addedBy: {
          agent: open.agent,
          background: open.landing === "backgroundTab",
          ...(faces[at] ? { face: faces[at] } : {}),
        },
      };
    },
    // `opens` and `faces` are new on every change to a mark of `keys`, which are the bar's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [opens, faces, keys.join("\n")],
  );
}

/** The face of the agent an open names (the last part of its handle, as the engine names it),
 *  from its roster row; null when the roster has no such agent. */
function faceOfAgent(
  rows: readonly Parameters<typeof resolveAgentFace>[0][] | null,
  agent: string,
): AgentFace | null {
  const row = rows?.find((r) => r.handle.split("/").pop() === agent);
  if (!row) return null;
  return resolveAgentFace(row, { name: row.rowNames?.primary || row.displayName || agent });
}
