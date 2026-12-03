// SPDX-License-Identifier: MIT
/**
 * A workspace tile's tab bar, with tiles on: the tile tab bar every other tile shows, with one
 * tab per terminal of the workspace (an agent's tab wears its face and name, a shell's its
 * terminal glyph), each with its status mark. A press on a tab shows that terminal, ✕ and
 * middle-click close it with the CLI area's close verb (Hide when running, End when idle), + New
 * tab opens a new terminal in the workspace, and a double-click or F2 renames it. Every action is
 * the CLI area's own, for this tile's workspace (`useTileTabActions`).
 *
 * A tab or a tile dragged onto the bar joins the workspace tile as a tab of its cell, drawn after
 * the terminals' tabs; the bar shows where it would go while it hovers. A joined tab shows its own
 * body in the tile, the same body it had, and drags out again like any tile tab.
 *
 * The one place the workspace tile's bar is chosen: the host's frame draws this, so drawing the
 * CLI area's strip here instead changes this file only.
 */
import { TerminalSquare } from "lucide-react";
import { useContext, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { agentRowNames } from "@/features/viewer/lib/agent-row-presentation";
import { isAgentSession } from "@/features/viewer/lib/hand-agents";
import type { TerminalTab } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { useTileDropGap } from "@/features/viewer/lib/tile-drag-state";
import {
  showAgentChat,
  showAgentCli,
  useAgentChatShown,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { useCliInputNeeded } from "./agent-activity-row";
import { TabFace } from "./agent-tab-label";
import { SessionChatCliSwitch } from "./session-chat-cli-switch";
import { SessionStatusMark } from "./session-status-mark";
import { useTabFace } from "./terminal-tab-bar";
import { TileTabBar, type TileTab } from "./tile-tab-bar";
import { TileTabsContext } from "./tile-tab-frame";
import { dragTerminalIntoTile, useWorkspaceTileTabs } from "./workspace-terminal-panels";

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

/** The shown terminal's Chat | CLI switch, icon only, as an agent tile's and the strip caption's:
 *  the same view and the same ⌘I. Nothing renders while no agent CLI runs in it. */
function TerminalTabSwitch({ tab }: { tab: TerminalTab }) {
  const chatShown = useAgentChatShown(tab.sessionId);
  const inputNeeded = useCliInputNeeded(tab.sessionId);
  return (
    <SessionChatCliSwitch
      tabId={tab.id}
      sessionId={tab.sessionId}
      mode={chatShown ? "chat" : "cli"}
      iconOnly
      party
      inputNeeded={inputNeeded}
      // A click moves the keyboard into the chosen view; an arrow key keeps it on the switch.
      onChange={(next, how) => {
        const focus = how === "pointer" ? "focus" : "keep";
        if (next === "chat") showAgentChat(tab.sessionId, focus);
        else showAgentCli(tab.sessionId, focus);
      }}
    />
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
  const view = useContext(TileTabsContext);
  const dropGap = useTileDropGap(workspaceId);
  // The tile's cell: the workspace's own tab, then the tabs joined to it.
  const cell = view ? tabsOf(view.cells, workspaceId) : null;
  const joined = useMemo(
    () => cell?.keys.filter((key) => key !== workspaceId) ?? [],
    [cell, workspaceId],
  );
  const shownJoined = cell && cell.active !== workspaceId ? cell.active : null;
  const activeKey = shownJoined ?? activeTabId ?? tabs[0]?.id ?? "";
  const tileTabs = useMemo<TileTab[]>(
    () => [
      ...tabs.map((tab, i) => {
        const primary = names[2 * i];
        const full = names[2 * i + 1];
        return {
          key: tab.id,
          kind: primary ? "agent" : "shell",
          name: primary ?? tab.name,
          fullName: full ?? tab.name,
          icon: <TerminalTabIcon tab={tab} active={tab.id === activeKey} />,
        } satisfies TileTab;
      }),
      ...joined.map((key) => ({ ...view!.describe(key), key })),
    ],
    [tabs, names, activeKey, joined, view],
  );
  const isJoined = (key: string) => joined.includes(key);
  const shownTerminal = shownJoined ? null : tabs.find((tab) => tab.id === activeKey);
  return (
    <TileTabBar
      tabs={tileTabs}
      activeKey={activeKey}
      onSelect={(key) => {
        if (isJoined(key)) return view?.onSelect(workspaceId, key);
        // A terminal's tab shows the workspace again over a joined tab.
        if (shownJoined) view?.onSelect(workspaceId, workspaceId);
        actions.onSelectTab(key);
      }}
      onClose={(key) =>
        isJoined(key) ? view?.onClose(workspaceId, key) : void actions.onCloseTab(key)
      }
      onNewTab={actions.onNewShell}
      onRename={actions.onRenameTab}
      canRename={(key) => !isJoined(key)}
      onDragPress={(e, key) => {
        if (key && isJoined(key)) return view?.onDragPress?.(workspaceId, key, e);
        // Only this Mac's terminals move into its tiles.
        const tab = tabs.find((t) => t.id === key);
        if (tab && !tab.origin) dragTerminalIntoTile(teamKey, workspaceId, tab, e);
      }}
      dropGap={dropGap}
      controls={shownTerminal ? <TerminalTabSwitch tab={shownTerminal} /> : undefined}
    />
  );
}
