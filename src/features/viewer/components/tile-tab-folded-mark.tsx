// SPDX-License-Identifier: MIT
/**
 * The mark a tile bar's +N wears: the most urgent status of the agents among the tabs folded
 * into it, drawn in a tab's mark's place and size, and nothing while each of them is quiet (or
 * every folded tab is a file's). It reads only the folded agents' sessions, so it is its own
 * component and an agent's change redraws this mark, not the bar.
 */
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

import { runningSessionOfAgentKey } from "../lib/session-of-agent-key";
import { ScopedStatusMark } from "./session-status-mark";

export function FoldedTabsMark({ keys }: { keys: readonly string[] }) {
  const sessionIds = useInboxSessionsStore(
    useShallow((s) =>
      keys.flatMap((key) => {
        const id = tileKindOf(key) === "agent" ? runningSessionOfAgentKey(key, s.sessions) : null;
        return id ? [id] : [];
      }),
    ),
  );
  if (sessionIds.length === 0) return null;
  return (
    <ScopedStatusMark
      scope={{ sessionIds }}
      context="Hidden tabs"
      quiet="hide"
      size="sm"
      className="absolute -top-0.5 -right-0.5"
    />
  );
}
