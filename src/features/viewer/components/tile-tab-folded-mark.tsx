// SPDX-License-Identifier: MIT
/**
 * The mark a tile bar's +N wears: the most urgent status of the agents among the tabs folded
 * into it, drawn in a tab's mark's place and size, and nothing while each of them is quiet (or
 * every folded tab is a file's). A workspace tile's terminal tab counts by its session, as an agent
 * tile does. It reads only the folded tabs' sessions, so it is its own component and an agent's
 * change redraws this mark, not the bar.
 */
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { selectTerminalTabIndex, useViewerStore } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

import { runningSessionOfAgentKey } from "../lib/session-of-agent-key";
import { ScopedStatusMark } from "./session-status-mark";

/** The session of the terminal tab `key` names, or "". */
function terminalSessionOf(index: ReturnType<typeof selectTerminalTabIndex>, key: string): string {
  for (const byWorkspace of Object.values(index))
    for (const tabs of Object.values(byWorkspace))
      for (const tab of tabs) if (tab.id === key) return tab.sessionId;
  return "";
}

export function FoldedTabsMark({ keys }: { keys: readonly string[] }) {
  const agentSessions = useInboxSessionsStore(
    useShallow((s) =>
      keys.flatMap((key) => {
        const id = tileKindOf(key) === "agent" ? runningSessionOfAgentKey(key, s.sessions) : null;
        return id ? [id] : [];
      }),
    ),
  );
  const terminalSessions = useViewerStore(
    useShallow((s) => {
      const terminals = keys.filter((key) => tileKindOf(key) === "shell");
      if (terminals.length === 0) return [];
      const index = selectTerminalTabIndex(s);
      return terminals.flatMap((key) => {
        const id = terminalSessionOf(index, key);
        return id ? [id] : [];
      });
    }),
  );
  const sessionIds = [...agentSessions, ...terminalSessions];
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
