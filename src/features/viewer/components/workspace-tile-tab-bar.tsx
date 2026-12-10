// SPDX-License-Identifier: MIT
/**
 * A workspace tile's tab bar, with tiles on: the tile tab bar every other tile shows, with one
 * tab per terminal of the workspace (an agent's tab wears its face and name, a shell's its
 * terminal glyph), each with its status mark. After its name, as on the strip's tab: the mail-off
 * glyph for a CLI typed by hand with no inbox waiter, the machine a remote tab runs on, and while
 * its agent has timers the alarm glyph, which opens the Timers popover. A tab whose agent waits on
 * you carries `data-tile-tab-needs`, with no line or dot added, and stays ahead in a narrow bar;
 * one waiting, crashed or offline and folded into +N gives +N its mark, as an agent tile's tab
 * does. A tab's tooltip adds its live folder and git branch, and an agent's its model and what it
 * is doing now. A press on a tab shows that terminal, ✕ and middle-click close it with the CLI
 * area's close verb (Hide when running, End when idle), + New tab opens the menu every tile has (Terminal
 * starts one in the workspace, Party opens its chat), and a double-click or F2 renames it. ⋯ and a right-click on a terminal's tab show
 * its menu (`WorkspaceTabMenu`); a joined tab's is its own. Every action is the CLI area's own,
 * for this tile's workspace (`useTileTabActions`).
 *
 * A tab or a tile dragged onto the bar joins the workspace tile as a tab of its cell, drawn after
 * the terminals' tabs; the bar shows where it would go while it hovers. A joined tab shows its own
 * body in the tile, the same body it had, and drags out again like any tile tab.
 *
 * The one place the workspace tile's bar is chosen: the host's frame draws this, so drawing the
 * CLI area's strip here instead changes this file only.
 */
import { TerminalSquare, X } from "lucide-react";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { useShallow } from "zustand/react/shallow";

import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { tabTimerTarget, useTabTimers } from "@/features/viewer/hooks/use-session-timers";
import { useTabTimerAgent } from "@/features/viewer/hooks/use-tab-timer-agent";
import { useSessionHomeWorkspace } from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { agentRowNames } from "@/features/viewer/lib/agent-row-presentation";
import { isFleetAgent } from "@/features/viewer/lib/agent-rows";
import { isAgentSession } from "@/features/viewer/lib/hand-agents";
import { isTypedByHand } from "@/features/viewer/lib/session-states";
import type { TerminalTab } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { useTileDropGap } from "@/features/viewer/lib/tile-drag-state";
import { reorderIndex } from "@/shared/tiling/tile-drag";
import {
  takeNewTabMenuRequest,
  useTileNewTabRequest,
} from "@/features/viewer/lib/tile-new-tab-request";
import { useReportTileTabDetail } from "@/features/viewer/lib/tile-tab-live";
import { useTileProblemsFlag } from "@/features/viewer/lib/tile-problems-flag";
import { useOpenItemOf, useOpenItemsOf } from "@/features/weft/hooks/use-needs-you-set";
import { MARK_WORDS } from "@/shared/lib/status-mark";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { selectAgentCrashStands, useAgentStateStore } from "@/shared/stores/agent-state-store";
import { timerTargetKey } from "@/features/viewer/lib/session-timers";
import {
  useSessionTimersStore,
  visibleTimers,
} from "@/features/viewer/stores/session-timers-store";
import {
  showAgentChat,
  showAgentCli,
  useAgentChatShown,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";

import { useCliInputNeeded } from "./agent-activity-row";
import { useAgentTabDetail } from "./agent-tab-face";
import { useProblemTabMark } from "./agent-tab-problem";
import { TabFace } from "./agent-tab-label";
import { useWaitingTabMark } from "./agent-tab-waiting";
import { SessionChatCliSwitch } from "./session-chat-cli-switch";
import { SessionStatusMark } from "./session-status-mark";
import { SessionTimersPopover } from "./session-timers-popover";
import { RemoteTabBadge, TabMailGlyph, TabTimersGlyph, useTabFace } from "./terminal-tab-bar";
import { TileNewTabMenu } from "./tile-new-tab-menu";
import { TileTabBar, type TileTab } from "./tile-tab-bar";
import { MinimizeGroupItem } from "./tile-move-menu";
import { TileTabsContext } from "./tile-tab-frame";
import { RemindPopover } from "./remind-popover";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { workspaceTileClosable, closeWorkspaceTile } from "@/features/viewer/lib/tile-key-actions";
import { startTileDrag } from "@/features/shell/components/tile-drop-handler";
import { revealWorkspaceInNav } from "@/features/workspaces-nav/lib/workspace-reveal-request";
import { dragTerminalIntoTile, useWorkspaceTileTabs } from "./workspace-terminal-panels";
import { WorkspaceTabMenu } from "./workspace-tile-tab-menu";

/** A terminal tab's icon: its agent's face with the status mark on its corner, else the
 *  terminal glyph with the mark. */
function TerminalTabIcon({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const face = useTabFace(tab.sessionId);
  // The one needs-you set, the host's, as an agent tile's tab reads it.
  const needs = useOpenItemOf(tab.sessionId).kind !== null;
  // The tab's live folder and git branch follow its name in its tooltip, and an agent's model
  // and what it is doing now.
  const handle = useAgentListProjectionStore(
    (s) =>
      s.sessions?.find((r) => isAgentSession(r) && r.sessionId === tab.sessionId)?.handle ?? null,
  );
  useReportTileTabDetail(tab.id, useAgentTabDetail(tab.sessionId, handle, true));
  const status = (
    <SessionStatusMark
      sessionId={tab.sessionId}
      exit={tab.exit}
      size="sm"
      className={face ? undefined : "absolute -top-0.5 -right-0.5"}
    />
  );
  return (
    // Marks the tab, for a popover its menu opens to hang from.
    <span
      data-workspace-tab={tab.id}
      data-tile-tab-needs={needs ? "" : undefined}
      className="contents"
    >
      {face ? (
        <TabFace face={face.face} tag={face.tag} active={active} status={status} />
      ) : (
        <span className="relative flex-shrink-0">
          <TerminalSquare size={12} className="opacity-70" />
          {status}
        </span>
      )}
    </span>
  );
}

/** Where a popover opened from `tabId`'s menu hangs: its tab, or its bar while the tab is folded
 *  into +N. */
function tabAnchor(tabId: string, tabs: readonly TerminalTab[]): HTMLElement | null {
  const mark = (id: string) => queryShown<HTMLElement>(`[data-workspace-tab="${CSS.escape(id)}"]`);
  const own = mark(tabId)?.closest<HTMLElement>('[role="tab"]');
  if (own) return own;
  for (const tab of tabs) {
    const bar = mark(tab.id)?.closest<HTMLElement>("[data-tile-bar]");
    if (bar) return bar;
  }
  return null;
}

/** The shown terminal's Chat | CLI flip, as an agent tile's: one icon, the view it is not showing,
 *  in the same place in both views, with the strip caption's view and ⌘I. The tile's ⋯ names the
 *  other view while the bar has no room for it. An agent's tab keeps it once the agent ended, its Chat showing
 *  the history; a shell has none. In a narrow bar it drops first, so the group's –, □ and × keep
 *  their room; ⌘I still switches. */
function TerminalTabSwitch({ tab }: { tab: TerminalTab }) {
  const chatShown = useAgentChatShown(tab.sessionId);
  // An agent's, running or ended: the roster keeps an ended agent's row.
  const agent = useAgentListProjectionStore(
    (s) => s.sessions?.some((r) => r.sessionId === tab.sessionId && isFleetAgent(r)) ?? false,
  );
  const inputNeeded = useCliInputNeeded(tab.sessionId);
  const fit = useTabBarFit();
  if (!fit.folders) return null;
  return (
    <SessionChatCliSwitch
      tabId={tab.id}
      sessionId={tab.sessionId}
      mode={chatShown ? "chat" : "cli"}
      single
      directOnly
      inputNeeded={inputNeeded}
      agent={agent}
      // A click moves the keyboard into the chosen view; an arrow key keeps it on the switch.
      onChange={(next, how) => {
        const focus = how === "pointer" ? "focus" : "keep";
        if (next === "chat") showAgentChat(tab.sessionId, focus, { ended: agent });
        else showAgentCli(tab.sessionId, focus);
      }}
    />
  );
}

/** An empty workspace tile's close ×: the tile closes as a tile of tabs does when its last tab
 *  leaves (one undo step, ⇧⌘T reopens it). Not drawn while it is the only tile. */
function EmptyTileClose({ teamKey, leaf }: { teamKey: string; leaf: string }) {
  const closable = useViewerStore((s) => workspaceTileClosable(s, teamKey, leaf));
  if (!closable || isForemanWorkspaceId(leaf)) return null;
  return (
    <button
      type="button"
      data-testid="workspace-tile-close"
      aria-label="Close tile"
      title="Close tile"
      onClick={() => closeWorkspaceTile(teamKey, leaf, { focus: true })}
      className="flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <X size={13} />
    </button>
  );
}

const stop = (e: SyntheticEvent) => e.stopPropagation();

/** A tab's alarm glyph after its name, while its agent has timers: a click opens the Timers
 *  popover (each timer's time, cancel and undo) without selecting or dragging the tab. */
function TabTimers({ tab, active }: { tab: TerminalTab; active: boolean }) {
  const [open, setOpen] = useState(false);
  const agent = useTabTimerAgent(tab.sessionId);
  const timers = useTabTimers(tab);
  const cwd = useSessionHomeWorkspace(tab.sessionId)?.cwd;
  return (
    <SessionTimersPopover
      open={open}
      onOpenChange={setOpen}
      target={timers.target}
      agentName={agent?.saved ? agent.name : null}
      offline={timers.offline}
      workspaceCwd={cwd}
      trigger={
        <span
          data-tile-tab-timers=""
          // The glyph is 11 px: a padded target, its margin taken back so the tab keeps its width.
          className="-m-1 flex cursor-pointer items-center rounded p-1 hover:bg-foreground/10"
          onPointerDown={stop}
          onClick={stop}
          onDoubleClick={stop}
        >
          <TabTimersGlyph tab={tab} id={`tile-tab-${tab.id}-timers`} active={active} />
        </span>
      }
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

/** Each tab's alarm glyph is drawn: it has timers, or was just woken by one. Read as one flag per
 *  tab, so a countdown elsewhere redraws no tab. */
function useTimerFlags(tabs: readonly TerminalTab[]): boolean[] {
  return useSessionTimersStore(
    useShallow((s) =>
      tabs.map((tab) => {
        if (tab.exit) return false;
        const key = timerTargetKey({ sessionId: tab.sessionId, machineId: tab.origin?.machineId });
        const rows = visibleTimers(s.bySession[key]?.rows, s.cancelling[key]);
        return !!rows?.length || !!s.woken[key];
      }),
    ),
  );
}

/** Each tab's problem mark, for the bar's +N: crashed, or its machine offline. The face's own
 *  status mark draws it on the tab. None with the tile problems flag off. */
function useProblemMarks(tabs: readonly TerminalTab[]): ("crashed" | "offline" | null)[] {
  const on = useTileProblemsFlag();
  const crashed = useAgentStateStore(
    useShallow((s) => tabs.map((tab) => on && selectAgentCrashStands(tab.sessionId)(s))),
  );
  return tabs.map((tab, i) =>
    !on ? null : tab.origin?.offlineSince !== undefined ? "offline" : crashed[i] ? "crashed" : null,
  );
}

/** Each tab typed by hand whose CLI armed no inbox waiter: it wears the mail-off glyph. */
function useMailOffFlags(tabs: readonly TerminalTab[]): boolean[] {
  return useAgentListProjectionStore(
    useShallow((s) =>
      tabs.map((tab) => {
        if (tab.exit) return false;
        const row = s.sessions?.find((r) => r.sessionId === tab.sessionId);
        return !!row && isTypedByHand(row);
      }),
    ),
  );
}

/** Why a terminal from another machine joins no tile of this Mac's. */
const REMOTE_TAB_REFUSAL =
  "This terminal runs on another machine, so it can't move into a tile here. Move to New Window opens it in its own window.";

/** The marks after a tab's name, as the strip's tab has them: mail-off, the machine a remote tab
 *  runs on, then the alarm glyph. */
function TabMarks({ tab, active, timed }: { tab: TerminalTab; active: boolean; timed: boolean }) {
  return (
    <span className="flex items-center gap-1">
      <TabMailGlyph tab={tab} id={`tile-tab-${tab.id}-mail`} />
      {tab.origin && (
        <RemoteTabBadge
          id={`tile-tab-${tab.id}-machine`}
          machineId={tab.origin.machineId}
          offline={tab.origin.offlineSince !== undefined}
          testId={`tile-tab-${tab.id}-machine`}
        />
      )}
      {timed && <TabTimers tab={tab} active={active} />}
    </span>
  );
}

export function WorkspaceTileTabBar({
  teamKey,
  workspaceId,
  leading,
}: {
  teamKey: string;
  workspaceId: string;
  /** Before the tabs: the area's workspace ▾ on the tile that carries it. */
  leading?: ReactNode;
}) {
  const { tabs, activeTabId, actions } = useWorkspaceTileTabs(teamKey, workspaceId);
  const names = useAgentNames(tabs);
  const timed = useTimerFlags(tabs);
  const mailOff = useMailOffFlags(tabs);
  // The one needs-you set, as each tab's face reads it.
  const waiting = useOpenItemsOf(tabs.map((tab) => tab.sessionId));
  const problems = useProblemMarks(tabs);
  const problemsKey = problems.join();
  const view = useContext(TileTabsContext);
  // + New tab opens the menu every tile has; its Terminal row starts a shell in this workspace.
  const [newTabOpen, setNewTabOpen] = useState(false);
  // An empty area's "+ New tab" link asks this bar for its menu: taken once, as any tile's is.
  useEffect(() => {
    const take = () => {
      if (takeNewTabMenuRequest(teamKey, workspaceId)) setNewTabOpen(true);
    };
    take();
    return useTileNewTabRequest.subscribe(take);
  }, [teamKey, workspaceId]);
  const workspace = useViewerStore((s) => s.workspaces[teamKey]?.find((w) => w.id === workspaceId));
  const dropGap = useTileDropGap(workspaceId);
  // The tile's cell: the workspace's own tab, then the tabs joined to it.
  const cell = view ? tabsOf(view.cells, workspaceId) : null;
  const joined = useMemo(
    () => cell?.keys.filter((key) => key !== workspaceId) ?? [],
    [cell, workspaceId],
  );
  const shownJoined = cell && cell.active !== workspaceId ? cell.active : null;
  // A joined agent's tab carries its waiting and problem marks, as in any other tile.
  const waitingMark = useWaitingTabMark(joined);
  const problemMark = useProblemTabMark(joined);
  const joinedMark = useCallback(
    (face: TileTab) => waitingMark(problemMark(face)),
    [waitingMark, problemMark],
  );
  const activeKey = shownJoined ?? activeTabId ?? tabs[0]?.id ?? "";
  const tileTabs = useMemo<TileTab[]>(
    () => [
      ...tabs.map((tab, i) => {
        const primary = names[2 * i];
        const full = names[2 * i + 1] ?? tab.name;
        const problem = problems[i];
        return {
          key: tab.id,
          kind: primary ? "agent" : "shell",
          name: primary ?? tab.name,
          fullName: problem ? `${full}, ${MARK_WORDS[problem].toLowerCase()}` : full,
          waiting: waiting[i],
          problem: problem ?? undefined,
          icon: <TerminalTabIcon tab={tab} active={tab.id === activeKey} />,
          badge:
            timed[i] || mailOff[i] || tab.origin ? (
              <TabMarks tab={tab} active={tab.id === activeKey} timed={timed[i]} />
            ) : undefined,
        } satisfies TileTab;
      }),
      ...joined.map((key) => joinedMark({ ...view!.describe(key), key })),
    ],
    // `problemsKey` stands for `problems`, a new array on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabs, names, timed, mailOff, waiting, problemsKey, activeKey, joined, view, joinedMark],
  );
  const isJoined = (key: string) => joined.includes(key);
  const shownTerminal = shownJoined ? null : tabs.find((tab) => tab.id === activeKey);
  // Remind this agent…: its popover outlives the menu it was picked from.
  const [remindTabId, setRemindTabId] = useState<string | null>(null);
  const remindTab = remindTabId ? tabs.find((t) => t.id === remindTabId) : undefined;
  const menuOf = (key: string) => {
    if (isJoined(key)) return view?.menuOf?.(key, workspaceId);
    const tab = tabs.find((t) => t.id === key);
    return tab ? (
      <WorkspaceTabMenu tab={tab} teamKey={teamKey} actions={actions} onRemind={setRemindTabId} />
    ) : null;
  };
  // The tile's ⋯ is the shown tab's rows, then Minimize group: the – parks the same tile.
  // Not on the only tile: the active workspace stays drawn, its – disabled.
  const canMinimize = useViewerStore((s) => workspaceTileClosable(s, teamKey, workspaceId));
  const shownMenu = menuOf(activeKey);
  const tileMenu = canMinimize ? (
    <>
      {shownMenu}
      {shownMenu && <DropdownMenuSeparator />}
      <MinimizeGroupItem teamKey={teamKey} cell={workspaceId} />
    </>
  ) : undefined;
  return (
    <>
      <TileTabBar
        leading={leading}
        tileMenu={tileMenu}
        // –, the box and × are the group's header's (`WorkspaceLeafHeader`), never the bar's.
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
        onNewTab={workspace ? undefined : actions.onNewShell}
        newTabMenu={
          workspace && (
            <TileNewTabMenu
              teamKey={teamKey}
              cell={workspaceId}
              own={{ workspace, onNewShell: actions.onNewShell }}
              onDone={() => setNewTabOpen(false)}
            />
          )
        }
        newTabOpen={newTabOpen}
        onNewTabOpenChange={setNewTabOpen}
        onRename={actions.onRenameTab}
        canRename={(key) => !isJoined(key)}
        onRevealTab={() => revealWorkspaceInNav(teamKey, workspaceId)}
        onDragPress={(e, key) => {
          if (key && isJoined(key)) return view?.onDragPress?.(workspaceId, key, e);
          // Only this Mac's terminals move into its tiles; another machine's says so.
          // The bar's empty part drags the whole tile.
          if (key === null) {
            void startTileDrag({
              teamKey,
              source: { kind: "tile", cell: workspaceId },
              pointerId: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              bar: null,
            });
            return;
          }
          const tab = tabs.find((t) => t.id === key);
          if (tab)
            dragTerminalIntoTile(
              teamKey,
              workspaceId,
              tab,
              e,
              tab.origin ? REMOTE_TAB_REFUSAL : undefined,
              // Dropped back on this bar, it moves among the workspace's terminals: its place is
              // the number of them the bar draws before the gap.
              (keys, gap) => {
                const ids = tabs.map((t) => t.id);
                const before = keys.slice(0, gap).filter((k) => ids.includes(k)).length;
                const to = reorderIndex(ids.indexOf(tab.id), before);
                if (to !== null) actions.onReorderTab(ids.indexOf(tab.id), to);
              },
            );
        }}
        dropGap={dropGap}
        controls={
          shownTerminal ? (
            <TerminalTabSwitch tab={shownTerminal} />
          ) : tabs.length === 0 && joined.length === 0 ? (
            <EmptyTileClose teamKey={teamKey} leaf={workspaceId} />
          ) : undefined
        }
        menuOf={menuOf}
      />
      {remindTab && (
        <TabRemind
          tab={remindTab}
          anchor={tabAnchor(remindTab.id, tabs)}
          onClose={() => setRemindTabId(null)}
        />
      )}
    </>
  );
}

/** Remind this agent…, picked from a tab's menu: the strip tab's Remind popover. */
function TabRemind({
  tab,
  anchor,
  onClose,
}: {
  tab: TerminalTab;
  anchor: HTMLElement | null;
  onClose: () => void;
}) {
  const agent = useTabTimerAgent(tab.sessionId);
  const cwd = useSessionHomeWorkspace(tab.sessionId)?.cwd;
  return (
    <RemindPopover
      open
      onOpenChange={(open) => !open && onClose()}
      target={tabTimerTarget(tab)}
      agentName={agent?.saved ? agent.name : null}
      offline={tab.origin?.offlineSince !== undefined}
      workspaceCwd={cwd}
      anchor={anchor}
    />
  );
}
