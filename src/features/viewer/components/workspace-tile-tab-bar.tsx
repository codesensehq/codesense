// SPDX-License-Identifier: MIT
/**
 * A workspace tile's tab bar, with tiles on: the tile tab bar every other tile shows, with one
 * tab per terminal of the workspace (an agent's tab wears its face and name, a shell's its
 * terminal glyph), each with its status mark. A press on a tab shows that terminal, ✕ and
 * middle-click close it with the CLI area's close verb (Hide when running, End when idle), + New
 * tab opens a new terminal in the workspace, and a double-click or F2 renames it. Every action is
 * the CLI area's own, for this tile's workspace (`useTileTabActions`).
 *
 * The one place the workspace tile's bar is chosen: the host's frame draws this, so drawing the
 * CLI area's strip here instead changes this file only.
 */
import { TerminalSquare } from "lucide-react";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { agentRowNames } from "@/features/viewer/lib/agent-row-presentation";
import { isAgentSession } from "@/features/viewer/lib/hand-agents";
import type { TerminalTab } from "@/features/viewer/lib/cli-workspace/store/viewer-access";

import { TabFace } from "./agent-tab-label";
import { SessionStatusMark } from "./session-status-mark";
import { useTabFace } from "./terminal-tab-bar";
import { TileTabBar, type TileTab } from "./tile-tab-bar";
import { useWorkspaceTileTabs } from "./workspace-terminal-panels";

/** A terminal tab's icon: its agent's face with the status mark on its corner, else the
 *  terminal glyph with the mark. */
function TerminalTabIcon({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const face = useTabFace(tab.sessionId);
  const status = (
    <SessionStatusMark
      sessionId={tab.sessionId}
      exit={tab.exit}
      size="sm"
      className={face ? undefined : "absolute -top-0.5 -right-0.5"}
    />
  );
  return face ? (
    <TabFace face={face.face} tag={face.tag} active={active} status={status} />
  ) : (
    <span className="relative flex-shrink-0">
      <TerminalSquare size={12} className="opacity-70" />
      {status}
    </span>
  );
}

/** Each tab's agent names, `[primary, full]` in tab order; nulls for a shell. */
function useAgentNames(tabs: readonly TerminalTab[]): (string | null)[] {
  return useAgentListProjectionStore(
    useShallow((s) =>
      tabs.flatMap((tab) => {
        const row = s.sessions?.find((r) => isAgentSession(r) && r.sessionId === tab.sessionId);
        if (!row) return [null, null];
        const names = agentRowNames(row);
        return [names.primary, names.full];
      }),
    ),
  );
}

export function WorkspaceTileTabBar({
  teamKey,
  workspaceId,
}: {
  teamKey: string;
  workspaceId: string;
}) {
  const { tabs, activeTabId, actions } = useWorkspaceTileTabs(teamKey, workspaceId);
  const names = useAgentNames(tabs);
  const activeKey = activeTabId ?? tabs[0]?.id ?? "";
  const tileTabs = useMemo<TileTab[]>(
    () =>
      tabs.map((tab, i) => {
        const primary = names[2 * i];
        const full = names[2 * i + 1];
        return {
          key: tab.id,
          kind: primary ? "agent" : "shell",
          name: primary ?? tab.name,
          fullName: full ?? tab.name,
          icon: <TerminalTabIcon tab={tab} active={tab.id === activeKey} />,
        };
      }),
    [tabs, names, activeKey],
  );
  return (
    <TileTabBar
      tabs={tileTabs}
      activeKey={activeKey}
      onSelect={(key) => actions.onSelectTab(key)}
      onClose={(key) => void actions.onCloseTab(key)}
      onNewTab={actions.onNewShell}
      onRename={actions.onRenameTab}
    />
  );
}
