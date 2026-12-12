// SPDX-License-Identifier: MIT
/**
 * The Workspaces tree's rows, this context's workspaces, and the workspace view's Open
 * section. A row is a workspace, open or closed (its icon in the foreground colour while open,
 * muted while closed), carrying its agents' marks, its needs-you count and its ⌘1…9 slot; it
 * opens to its child workspaces, which open the same way. Rows rename, close, move and drag.
 * The Open section lists the current workspace's tile groups and their tiles, agents among them.
 */
import { useWorkspaceRevealRequest } from "../lib/workspace-reveal-request";
import { ArrowRight, ChevronRight, Ellipsis, Layers, SquareStack, X } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import { toast } from "sonner";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { frozenTabMachineIn, isRemoteMachineId } from "@/features/machines/lib/machine-offline";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { useMachinesStore } from "@/features/machines/stores/machines-store";
import { ConfirmActionDialog } from "@/features/settings/components/confirm-action-dialog";
import {
  HostAgentPopover,
  HostAgentRowMenu,
  useHostAgentMenu,
} from "@/features/shell/host-agent-menu";
import { useAgentStop } from "@/features/viewer/components/agent-stop-dialog";
import { blockedLine } from "@/features/viewer/components/agents-tree-view";
import { useTabFace } from "@/features/viewer/components/terminal-tab-bar";
import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useScopeMark } from "@/features/viewer/hooks/use-active-workspace-terminal-tabs";
import { useJumpKeyText } from "@/features/viewer/hooks/use-shortcut-text";
import { useAgentStatusOf } from "@/features/viewer/hooks/use-agent-status-of";
import { teamPlace, useWaitingSessions } from "@/features/viewer/hooks/use-waiting-set";
import { useAgentListNodes } from "@/features/viewer/lib/agent-list-projection";
import { openPartyChat } from "@/features/viewer/lib/open-party-tab";
import { countLabel } from "@/features/inbox/lib/count-label";
import { useRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import { activityLine } from "@/features/viewer/lib/agent-list-search";
import { agentRowLabel, formatElapsed } from "@/features/viewer/lib/agent-row-presentation";
import { useSessionProgress } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import {
  deleteNamedWorkspaceTile,
  deleteStopsText,
  duplicateNamedWorkspaceTile,
  nameNamedWorkspace,
  newNamedWorkspace,
} from "@/features/viewer/lib/named-workspaces-app";
import { isMainSlot, openWorkspaceLabel } from "@/features/viewer/lib/terminal-column";
import { showAgent } from "@/features/viewer/lib/show-agent";
import { storyPageKey } from "@/features/viewer/lib/story-workspace";
import {
  focusTileCell,
  openKeyInTiles,
  renameTileGroup,
} from "@/features/viewer/lib/tile-key-actions";
import { workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { useTreeStoryStatusById } from "@/features/viewer/lib/team-surface-store";
import { cn } from "@/lib/utils";
import { StatusMark } from "@/shared/components/status-mark";
import { hasCommandModifier, hasMod } from "@/shared/lib/shortcuts/keystroke";
import { useNow } from "@/shared/hooks/use-now";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { questionFor } from "@/shared/lib/managed-session";
import {
  isQuietMark,
  MARK_WORDS,
  markOfAgentStatus,
  markWithAvailability,
  type StatusMarkKind,
} from "@/shared/lib/status-mark";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import {
  agentsDeleteStops,
  namedWorkspaceById,
  setNamedWorkspaceFolder,
  useNamedWorkspaceFolder,
  useNamedWorkspaces,
} from "@/shared/stores/named-workspaces";
import { chooseFolder } from "@/features/org/lib/context-repo-actions";
import { useStatusState } from "@/shared/stores/status-taxonomy-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useWorkspaceUse } from "@/shared/stores/workspace-use";
import { activateTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useContextGit } from "@/features/git-sync/store/use-context-git-store";
import { parseTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import type { AgentSessionRow } from "@/tauri/commands";

import {
  agentsByWorkspace,
  buildWorkspaceList,
  openWorkspaceInput,
  parseWorkspaceQuery,
  type UsedAt,
  type WorkspaceListRow,
  type WorkspaceNode,
  type WorkspaceSort,
} from "../lib/workspace-list-model";
import { reorderStripSlot } from "@/features/viewer/stores/strip-slots-store";
import { closeWorkspaceRow } from "../lib/close-workspace-row";
import { forgetReopenedStories, useClosedStories, type ClosedStory } from "../lib/closed-stories";
import { planWorkspaceClose, type WorkspaceClosePlan } from "../lib/workspace-close-plan";
import { openWorkspaceRow } from "../lib/open-workspace-row";
import { placeAgents } from "../lib/workspace-marks";
import {
  migrateWorkspaceGroups,
  moveWorkspace,
  parentMapOf,
  useParentMap,
} from "../lib/workspace-placement";
import { subscribeLegacyGroups } from "../lib/legacy-groups";
import { loadStoredLayout } from "../lib/stored-layouts";
import { changesByWorkspace, type WorkspaceFolders } from "../lib/workspace-folder";
import {
  ancestors,
  childrenOf,
  dropPlacement,
  indentLevel,
  rollUp,
  type DropZone,
  type RollUp,
} from "../lib/workspace-parents";
import {
  type GroupNode,
  namesOfGroups,
  placeAgentsInGroups,
  type TileNode,
  useWorkspaceTrees,
  type WorkspaceTree,
} from "../lib/workspace-tree";
import { NAV_ROW } from "./nav-row";
import { MoveIntoMenu } from "./workspace-move-menu";

/** `text` with its first match of `find` marked. */
function Highlight({ text, find }: { text: string; find: string }) {
  const at = find ? text.toLowerCase().indexOf(find) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-sm bg-primary/25 text-inherit">
        {text.slice(at, at + find.length)}
      </mark>
      {text.slice(at + find.length)}
    </>
  );
}

const NO_AGENTS: readonly AgentSessionRow[] = [];
const NO_CHANGES: ReadonlyMap<string, number> = new Map();
const NO_CLOSED: readonly ClosedStory[] = [];
/** The activity icon's box on a workspace or agent row. */
const ROW_ICON_PX = 8;

/** The row at the head of a tree item: the button that takes focus. */
function rowButtonOf(item: Element | null | undefined): HTMLElement | null {
  return item?.querySelector<HTMLElement>(":scope > div > [data-tree-nav]") ?? null;
}

/** ⌘↑ (Ctrl↑ elsewhere) moves focus to the top-level row the focused row sits under. */
function jumpToTopLevel(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key !== "ArrowUp" || !hasMod(event) || event.altKey) return false;
  const target = event.target as HTMLElement;
  if (target.closest("input, [role=menu]")) return false;
  let item = target.closest<HTMLElement>("[role=treeitem]");
  for (
    let up = item?.parentElement?.closest<HTMLElement>("[role=treeitem]");
    up;
    up = item?.parentElement?.closest<HTMLElement>("[role=treeitem]")
  )
    item = up;
  const top = rowButtonOf(item);
  if (!top) return false;
  event.preventDefault();
  top.focus();
  return true;
}

/** ↑ and ↓ move focus between the tree's rows (workspaces, groups and tiles, agents among them);
 *  ⌘↑ jumps to the top-level workspace. */
export function moveInTree(event: KeyboardEvent<HTMLElement>): void {
  if (jumpToTopLevel(event)) return;
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if ((event.target as HTMLElement).closest("input, [role=menu]")) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tree-nav]")];
  const at = items.indexOf((event.target as HTMLElement).closest("[data-tree-nav]") as HTMLElement);
  const next = items[event.key === "ArrowDown" ? at + 1 : at - 1];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/** A printable key typed on a row (no ⌘, Ctrl or ⌥; Space toggles the row) starts a search. */
export function typesAhead(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.key.length !== 1 || event.key === " ") return false;
  if (hasCommandModifier(event)) return false;
  return !(event.target as HTMLElement).closest("input, [role=menu], [role=dialog]");
}

/**
 * One Tab stop for the whole tree (roving tabindex): the row that last had focus while it is still
 * there, else the active workspace's row, else the first row, is in the tab order; every other row
 * is reached with the arrow keys. Re-applied after each render, since rows come and go as
 * workspaces open and close.
 */
export function useRovingTree(tree: RefObject<HTMLElement | null>): void {
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const rows = [...(tree.current?.querySelectorAll<HTMLElement>("[data-tree-nav]") ?? [])];
    const stop =
      (last.current?.isConnected && rows.includes(last.current) ? last.current : null) ??
      rows.find((row) => row.getAttribute("aria-current") === "page") ??
      rows[0];
    for (const row of rows) row.tabIndex = row === stop ? 0 : -1;
  });
  useEffect(() => {
    const el = tree.current;
    if (!el) return;
    const onFocus = (event: FocusEvent) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>("[data-tree-nav]");
      if (!row) return;
      last.current = row;
      for (const other of el.querySelectorAll<HTMLElement>("[data-tree-nav]"))
        other.tabIndex = other === row ? 0 : -1;
    };
    el.addEventListener("focusin", onFocus);
    return () => el.removeEventListener("focusin", onFocus);
  }, [tree]);
}

/** A workspace the list brings into view: its parents open once per `n`, and with `scroll` it
 *  scrolls to the row. */
interface Showing {
  id: string;
  n: number;
  scroll: boolean;
  /** The workspace's parents. */
  path: ReadonlySet<string>;
}

/** The tile that has focus in the active workspace: the list shows it, opening only its own
 *  ancestors. */
interface Reveal {
  id: string;
  workspaceId: string;
  cell: string;
  key: string;
  /** The list scrolls to the tile's row: only when the workspace changed, never when focus
   *  leaves the tiles and comes back (a pane opening or closing) or moves to another tile of the
   *  same workspace. */
  scroll: boolean;
}

export function useReveal(teamKey: string, activeId: string | undefined): Reveal | null {
  const scope = activeId ? workspaceScopeOf(teamKey, activeId) : null;
  const cell = useTileFocus((s) => (scope ? (s.byTeam[scope]?.focused ?? null) : null));
  const key = useTileCellTabs((s) =>
    cell ? tabsOf(cellsOfTeam(s.byTeam, teamKey), cell).active : null,
  );
  const found = useMemo(
    () =>
      activeId && cell && key
        ? { id: `${activeId}|${cell}|${key}`, workspaceId: activeId, cell, key }
        : null,
    [activeId, cell, key],
  );
  // The workspace the last reveal was in, and the one reveal the list scrolls for: set as a
  // reveal of a new workspace first appears, and spent once that reveal ends (React's
  // adjust-state-while-rendering). The right or bottom pane taking focus away and giving it back
  // finds the same workspace, so it scrolls nothing.
  const [last, setLast] = useState<{ workspaceId: string; scrollId: string | null } | null>(null);
  if (found && found.workspaceId !== last?.workspaceId)
    setLast({ workspaceId: found.workspaceId, scrollId: found.id });
  else if (last?.scrollId && found?.id !== last.scrollId) setLast({ ...last, scrollId: null });
  return useMemo(
    () => (found ? { ...found, scroll: found.id === last?.scrollId } : null),
    [found, last],
  );
}

/** The Workspaces tree's part of this list: the workspaces of one context. The tree owns the search, the tree role and
 *  its keys; the part gives the repo's workspaces as rows, workspaces only, with no tiles. */
export interface WorkspacesTreePart {
  query: string;
  /** The repo the window shows: its active workspace is the current one. */
  current: boolean;
  /** Whether a workspace with these folders belongs to this repo; keep it stable. */
  holds: (ws: WorkspaceFolders) => boolean;
}

export function WorkspacesList({ teamKey, part }: { teamKey: string; part: WorkspacesTreePart }) {
  const { holds: inRepo, query, current } = part;
  const everyNamed = useNamedWorkspaces();
  const named = useMemo(() => everyNamed.filter(inRepo), [everyNamed, inRepo]);
  const workspaces = useTeamWorkspaces(teamKey);
  const parents = useParentMap(teamKey);
  const teamActiveId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  // Only the repo the window shows has a current workspace.
  const activeId = current ? teamActiveId : undefined;
  // One list: the open workspaces first, in their ⌘1…9 order, nested, then the closed ones.
  const sort: WorkspaceSort = "open";
  const slots = useViewerStore((s) => s.trayOrderByTeam[teamKey]);
  const slotOf = useMemo(() => {
    const out = new Map<string, number>();
    (slots ?? []).slice(0, 9).forEach((id, i) => {
      if (id) out.set(id, i + 1);
    });
    return out;
  }, [slots]);
  const usedRecord = useWorkspaceUse((s) => s.usedAt);
  const usedAt = useMemo<UsedAt>(() => new Map(Object.entries(usedRecord)), [usedRecord]);
  const [frozen, setFrozen] = useState<UsedAt | null>(null);
  const holds = useRef({ pointer: false, focus: false });
  const openWorkspaces = useMemo(() => workspaces.map(openWorkspaceInput), [workspaces]);
  const closedStories = useClosedStories((s) => s.byTeam[teamKey]) ?? NO_CLOSED;
  // A closed story's row goes back to Open when its workspace opens again.
  useEffect(() => {
    forgetReopenedStories(teamKey, new Set(workspaces.map((w) => w.id)));
  }, [teamKey, workspaces]);
  const nodes = useAgentListNodes(teamKey);
  const agents = useMemo(() => agentsByWorkspace(placeAgents(nodes)), [nodes]);
  const waitingSet = useWaitingSessions(teamPlace(teamKey));
  const needsById = useMemo(() => {
    const out = new Map<string, number>();
    for (const [id, rows] of agents) {
      const n = rows.filter((a) => !!a.sessionId && waitingSet.has(a.sessionId)).length;
      if (id && n > 0) out.set(id, n);
    }
    return out;
  }, [agents, waitingSet]);
  const agentNames = useMemo(
    () =>
      new Map(
        [...agents].flatMap(([id, rows]) => (id ? [[id, rows.map(agentRowLabel)] as const] : [])),
      ),
    [agents],
  );
  const treeRows = useMemo(() => {
    const openIds = new Set(openWorkspaces.map((w) => w.id));
    const namedIds = new Set(named.map((n) => n.id));
    return [
      ...named.map((n) => ({
        id: n.id,
        name: n.name,
        open: n.open || openIds.has(n.id),
        tabs: n.tabs,
        storyId: n.storyId,
      })),
      ...openWorkspaces
        .filter((w) => !namedIds.has(w.id))
        .map((w) => ({
          id: w.id,
          name: w.name,
          open: true,
          kind: w.storyId ? "story" : undefined,
          storyId: w.storyId,
        })),
      ...closedStories
        .filter((c) => !openIds.has(c.id) && !namedIds.has(c.id))
        .map((c) => ({ id: c.id, name: c.name, open: false, kind: "story", storyId: c.storyId })),
    ];
  }, [named, openWorkspaces, closedStories]);
  const loaded = useWorkspaceTrees(teamKey, treeRows);
  // Each agent sits in the tile of its session, in its workspace's groups.
  const trees = useMemo(
    () =>
      new Map(
        [...loaded].map(([id, tree]) => [
          id,
          { ...tree, groups: placeAgentsInGroups(tree.groups, agents.get(id) ?? NO_AGENTS) },
        ]),
      ),
    [loaded, agents],
  );
  const tileNames = useMemo(
    () => new Map([...trees].map(([id, t]) => [id, namesOfGroups(t.groups)] as const)),
    [trees],
  );
  const live = useMemo<UsedAt>(
    () =>
      new Map([
        ...openWorkspaces.map((w) => [w.id, usedAt.get(w.id) ?? 0] as const),
        ...named.map((n) => [n.id, n.lastUsedAtMs] as const),
      ]),
    [usedAt, named, openWorkspaces],
  );
  // The list keeps its order while the pointer is over it or it has focus; it re-sorts on leave.
  const hold = (kind: "pointer" | "focus", on: boolean) => {
    holds.current[kind] = on;
    setFrozen(holds.current.pointer || holds.current.focus ? (prev) => prev ?? live : null);
  };
  const model = useMemo(
    () =>
      buildWorkspaceList({
        named,
        openWorkspaces,
        closedStories,
        parents,
        query,
        sort,
        agentNames,
        tileNames,
        usedAt,
        frozen,
      }),
    [
      named,
      openWorkspaces,
      closedStories,
      parents,
      query,
      sort,
      agentNames,
      tileNames,
      usedAt,
      frozen,
    ],
  );
  const find = parseWorkspaceQuery(query).text;
  const waiting = waitingSet;
  const [deleting, setDeleting] = useState<WorkspaceListRow | null>(null);
  const [closing, setClosing] = useState<{
    row: WorkspaceListRow;
    plan: WorkspaceClosePlan;
  } | null>(null);
  // Close is a deliberate stop: the workspace's agents end, and a parent's open subtree closes with
  // it. It asks first when an agent is working or a subtree closes; otherwise it just closes.
  const nameOf = new Map(treeRows.map((r) => [r.id, r.name]));
  const runClose = (plan: WorkspaceClosePlan) =>
    withErrorToast(
      (async () => {
        for (const { id } of plan.order) {
          const ws = useViewerStore.getState().workspaces[teamKey]?.find((w) => w.id === id);
          if (ws) await closeWorkspaceRow(teamKey, ws, nameOf.get(id));
        }
      })(),
      "Couldn't close the workspace: ",
    );
  const requestClose = (row: WorkspaceListRow) => {
    if (isForemanWorkspaceId(row.id)) return;
    const open = new Set(treeRows.filter((r) => r.open).map((r) => r.id));
    const plan = planWorkspaceClose(row.id, parents, open, (id) =>
      (agents.get(id) ?? NO_AGENTS).map((a) => ({
        handle: a.handle,
        name: agentRowLabel(a),
        status: a.effectiveStatus ?? "unknown",
      })),
    );
    if (plan.order.length === 0) return;
    if (plan.confirm) setClosing({ row, plan });
    else runClose(plan);
  };
  const deletingKids = deleting ? childrenOf(parents, deleting.id).length : 0;

  // The groups the old list drew as sections become parent workspaces, once per team: now, and
  // again when a team's groups are read later.
  useEffect(() => {
    const migrate = () =>
      withErrorToast(migrateWorkspaceGroups(teamKey), "Couldn't nest your old groups: ");
    migrate();
    return subscribeLegacyGroups(migrate);
  }, [teamKey]);

  // A workspace the list shows: after a move, or when it becomes the active one, its parents
  // open, once per show; a move also scrolls it into view.
  const [showing, setShowing] = useState<Showing | null>(null);
  const showCount = useRef(0);
  const show = useCallback(
    (id: string, scroll: boolean) =>
      setShowing({
        id,
        scroll,
        n: ++showCount.current,
        path: new Set(ancestors(parentMapOf(teamKey), id)),
      }),
    [teamKey],
  );
  // Whatever switched it (a click, ⌘1…9, the palette, an agent), the active workspace's row is
  // shown: its parents open and it scrolls into view.
  useEffect(() => {
    if (activeId) show(activeId, true);
  }, [activeId, show]);
  // An agent's open of a workspace shows its row too, even when the main area stays as it is.
  const revealAsk = useWorkspaceRevealRequest((s) => s.request);
  useEffect(() => {
    if (revealAsk && revealAsk.teamKey === teamKey) show(revealAsk.workspaceId, true);
  }, [revealAsk, teamKey, show]);
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => setShowing(null), 1500);
    return () => clearTimeout(timer);
  }, [showing]);

  // The workspaces the list holds: a roll-up counts only these.
  const existing = useMemo(
    () =>
      new Set([
        ...named.map((n) => n.id),
        ...openWorkspaces.map((w) => w.id),
        ...closedStories.map((c) => c.id),
      ]),
    [named, openWorkspaces, closedStories],
  );

  // Which rows are open, kept across renders.
  const [expansion] = useState(() => new Map<string, boolean>());
  // The workspace being dragged, read by every row's dragover (the payload isn't readable then).
  const dragged = useRef<string | null>(null);
  const dnd = useMemo<WorkspaceDnd>(
    () => ({
      dragged,
      drop: (id, targetId, zone) => {
        const placement = dropPlacement(parentMapOf(teamKey), id, targetId, zone);
        if (!placement.ok) {
          toast.error(placement.reason);
          return;
        }
        place(teamKey, id, placement.parentId, (moved) => show(moved, true));
        // Beside another open workspace, it also takes that place in the ⌘1…9 order.
        if (zone !== "into") void reorderStripSlot(teamKey, id, targetId, zone);
      },
    }),
    [teamKey, show],
  );
  // Each workspace's changed files, counted in its own folder; only the repo the window shows has
  // its changes read.
  const changedPaths = useContextGit(teamKey).byPath;
  const contentRoot = useOrgStore((s) => {
    const { orgSlug, teamName } = parseTeamKey(teamKey);
    const root = s.orgs.find((o) => o.slug === orgSlug)?.org_root;
    return root && teamName ? pathToTeamContentDirSync(root, teamName) : "";
  });
  const changesById = useMemo(
    () =>
      current
        ? changesByWorkspace(
            // An open named workspace is read by its record, which holds its link.
            new Map<string, WorkspaceFolders>([
              ...openWorkspaces.map((w) => [w.id, w] as const),
              ...named.map((n) => [n.id, n] as const),
            ]),
            contentRoot,
            changedPaths.keys(),
          )
        : NO_CHANGES,
    [current, named, openWorkspaces, contentRoot, changedPaths],
  );
  // The current workspace's parents carry the trail down to it.
  const trailIds = useMemo(
    () => new Set(activeId ? ancestors(parents, activeId) : []),
    [activeId, parents],
  );
  const rowProps = (row: WorkspaceListRow) => ({
    teamKey,
    expansion,
    dnd,
    row,
    current: row.id === activeId,
    agents: agents.get(row.id) ?? NO_AGENTS,
    waiting,
    onDelete: setDeleting,
    onClose: requestClose,
    onTrail: trailIds.has(row.id),
    find,
    moveTree: model.moveTree,
    showing,
    onMoved: (id: string) => show(id, true),
    forceOpen: model.forcedOpen.has(row.id),
    slot: row.open ? slotOf.get(row.id) : undefined,
    needsOwn: needsById.get(row.id) ?? 0,
    needsBelow: 0,
    changesOwn: changesById.get(row.id) ?? 0,
  });
  /** A top-level or nested row with its child workspaces under it. */
  const renderNode = (node: WorkspaceNode, depth = 0): ReactNode => {
    const roll = rollUp(parents, node.row.id, (id) => existing.has(id));
    return (
      <WorkspaceRow
        key={node.row.id}
        {...rowProps(node.row)}
        depth={depth}
        roll={roll}
        needsBelow={roll.ids.reduce((sum, id) => sum + (needsById.get(id) ?? 0), 0)}
        changesBelow={roll.ids.reduce((sum, id) => sum + (changesById.get(id) ?? 0), 0)}
      >
        {node.children.length > 0
          ? node.children.map((child) => renderNode(child, depth + 1))
          : null}
      </WorkspaceRow>
    );
  };
  const dialogs = (
    <>
      <ConfirmActionDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete “${deleting?.name ?? ""}”?`}
        description={`The layout is forgotten. ${deleteStopsText(
          agentsDeleteStops(
            deleting ? (namedWorkspaceById(deleting.id) ?? { agents: [] }) : { agents: [] },
          ),
        )} Agents keep their chats under their roles, and no files are touched.${
          deletingKids > 0
            ? ` Its ${deletingKids} workspace${deletingKids === 1 ? "" : "s"} move up a level; none is deleted.`
            : ""
        }`}
        confirmLabel="Delete"
        loadingLabel="Deleting…"
        loading={false}
        onConfirm={() => {
          const row = deleting;
          if (!row) return;
          setDeleting(null);
          // An open one closes first; the agents launched into it stop.
          withErrorToast(
            deleteNamedWorkspaceTile(teamKey, row.id),
            "Couldn't delete the workspace: ",
          );
        }}
        testId="workspace-delete-confirm"
      />
      <ConfirmActionDialog
        open={closing !== null}
        onOpenChange={(open) => {
          if (!open) setClosing(null);
        }}
        title={`Close “${closing?.row.name ?? ""}”?`}
        description={closing ? closeDescription(closing.plan) : ""}
        confirmLabel={closing ? closeConfirmLabel(closing.plan) : "Close"}
        loadingLabel="Closing…"
        loading={false}
        onConfirm={() => {
          const plan = closing?.plan;
          setClosing(null);
          if (plan) runClose(plan);
        }}
        testId="workspace-close-confirm"
      >
        {closing && <ClosingAgentsList plan={closing.plan} names={treeRows} />}
      </ConfirmActionDialog>
    </>
  );
  // The repo's rows, nested: the open ones first, then the closed; a search lists its matches
  // under their parents. A workspace dropped on the empty space below them goes to the top
  // level. The rows keep their order while the pointer is over them or they have focus.
  return (
    <div
      role="group"
      data-testid="workspaces-tree-part"
      onPointerEnter={() => hold("pointer", true)}
      onPointerLeave={() => hold("pointer", false)}
      onFocusCapture={() => hold("focus", true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold("focus", false);
      }}
      onDragOver={(e) => {
        if (e.target !== e.currentTarget || !dragged.current) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDrop={(e) => {
        if (e.target !== e.currentTarget || !dragged.current) return;
        e.preventDefault();
        const id = dragged.current;
        dragged.current = null;
        place(teamKey, id, null, (moved) => show(moved, true));
      }}
    >
      {!model.noMatch &&
        (query.trim() ? model.roots : [...model.openRoots, ...model.savedRoots]).map((node) =>
          renderNode(node),
        )}
      {dialogs}
    </div>
  );
}

/** The close confirm's words: what closes with the workspace and what stops. */
function closeDescription(plan: WorkspaceClosePlan): string {
  const under = plan.order.length - 1;
  const subtree =
    under > 0
      ? `Its ${under} open workspace${under === 1 ? "" : "s"} under it close${under === 1 ? "s" : ""} too. `
      : "";
  const stops =
    plan.agentCount === 0
      ? "Its terminals end."
      : plan.busyCount > 0
        ? `${plan.busyCount} of ${plan.agentCount} agent${plan.agentCount === 1 ? " is" : "s are"} working now; closing stops ${plan.agentCount === 1 ? "it" : "them all"}.`
        : `Closing stops ${plan.agentCount === 1 ? "its agent" : `its ${plan.agentCount} agents`}.`;
  return `${subtree}${stops} The layout, worktree and files are kept, and it reopens from Closed.`;
}

function closeConfirmLabel(plan: WorkspaceClosePlan): string {
  return plan.agentCount === 0
    ? "Close"
    : `Close and stop ${plan.agentCount} agent${plan.agentCount === 1 ? "" : "s"}`;
}

/** The agents a close stops, grouped by workspace, the working ones marked. */
function ClosingAgentsList({
  plan,
  names,
}: {
  plan: WorkspaceClosePlan;
  names: readonly { id: string; name: string }[];
}) {
  const withAgents = plan.order.filter((ws) => ws.agents.length > 0);
  if (withAgents.length === 0) return null;
  const nameOf = (id: string) => names.find((r) => r.id === id)?.name ?? id;
  return (
    <ul
      data-testid="workspace-close-agents"
      className="max-h-48 space-y-1.5 overflow-y-auto text-sm"
    >
      {withAgents.map((ws) => (
        <li key={ws.id} data-closing-workspace={ws.id}>
          <div className="text-xs font-medium text-muted-foreground">{nameOf(ws.id)}</div>
          <ul className="pl-2">
            {ws.agents.map((a) => (
              <li key={a.handle} data-closing-agent={a.handle} data-busy={a.busy || undefined}>
                {a.name}
                {a.busy && <span className="ml-1.5 text-xs text-muted-foreground">working</span>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** What a row's drag and drop shares with the list: the workspace in flight, and what a drop does. */
interface WorkspaceDnd {
  dragged: MutableRefObject<string | null>;
  drop: (id: string, targetId: string, zone: DropZone) => void;
}

/** The story's stage as a word in the stage's colour, on a button of its own that opens the story
 *  page. A story with no stage reads "no stage" in grey. */
function StoryBadge({ teamKey, storyId }: { teamKey: string; storyId: string }) {
  const stage = useStatusState(useTreeStoryStatusById(teamKey, storyId));
  const word = stage?.label ?? "no stage";
  const shown = word.length > STAGE_MAX ? `${word.slice(0, STAGE_MAX)}…` : word;
  return (
    <button
      type="button"
      data-story-badge={storyId}
      aria-label={`Story ${storyId}, ${word}. Open story`}
      title={`${storyId} · ${word}`}
      className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] leading-4 text-muted-foreground hover:bg-accent/60"
      style={stage?.color ? { color: stage.color } : undefined}
      onClick={() => openKeyInTiles(teamKey, storyPageKey(storyId), { empty: true })}
    >
      {shown}
    </button>
  );
}

/** Custom stage names longer than this truncate, with the whole name in the tooltip. */
const STAGE_MAX = 10;

/** "◉3": the person's unread in an open workspace's Party room, violet. A click opens the room,
 *  as the workspace header's ◉ Party chip and ⌥⌘G do. Nothing at 0. */
function PartyCount({ teamKey, workspaceId }: { teamKey: string; workspaceId: string }) {
  const workspace = useViewerStore((s) => s.workspaces[teamKey]?.find((w) => w.id === workspaceId));
  const unread = useRoomUnreadForYou(workspace ? chatIdForWorkspace(workspace) : null);
  if (!workspace || unread <= 0) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      data-party-count={unread}
      aria-label={`Party chat, ${unread} unread`}
      title="Party chat"
      className="shrink-0 rounded px-0.5 text-[11px] font-semibold tabular-nums hover:bg-muted"
      style={{ color: "var(--theme-chat-party-bg)" }}
      onClick={(e) => {
        e.stopPropagation();
        openPartyChat(teamKey, workspace);
      }}
    >
      ◉{countLabel(unread)}
    </button>
  );
}

interface WorkspaceRowProps {
  teamKey: string;
  row: WorkspaceListRow;
  current: boolean;
  agents: readonly AgentSessionRow[];
  waiting: ReadonlySet<string>;
  onDelete: (row: WorkspaceListRow) => void;
  /** The search's free text, marked where it matches. */
  find: string;
  /** How many levels down the row sits: 0 at the top level. */
  depth?: number;
  /** What its child workspaces say while it is collapsed. */
  roll?: RollUp;
  /** Its child workspaces' rows, shown below it. */
  children?: ReactNode;
  /** Its ⌘1…9 number, when it is open and holds one. */
  slot?: number;
  /** Closes it, asking first when that stops working agents or a subtree. */
  onClose: (row: WorkspaceListRow) => void;
  /** How many of its own agents are in the needs-you set. */
  needsOwn: number;
  /** How many changed files sit in its own folder; collapsed, its children's too. */
  changesOwn?: number;
  changesBelow?: number;
  /** How many of its descendants' agents are, shown while it is collapsed. */
  needsBelow: number;
  /** Every workspace as a tree, for "Move into". */
  moveTree: readonly WorkspaceNode[];
  /** The workspace the list is bringing into view. */
  showing: Showing | null;
  /** Called with a workspace id once it has moved, to bring it into view. */
  onMoved: (id: string) => void;
  /** A search opens the row: a match is under it. */
  forceOpen?: boolean;
  /** Which rows are open, by id, kept by the list. */
  expansion: Map<string, boolean>;
  /** The drag and drop the rows share. */
  dnd: WorkspaceDnd;
  /** The current workspace is under it: it carries the tree's trail. */
  onTrail?: boolean;
}

const openRow = openWorkspaceRow;

/** The mime type of a dragged workspace row. */
const WORKSPACE_MIME = "application/x-cs-workspace";
/** How long a dragged workspace rests on a closed row before it opens. */
const DRAG_OPEN_MS = 600;

const WorkspaceRow = memo(function WorkspaceRow({
  teamKey,
  row,
  current,
  agents,
  waiting,
  onDelete,
  find,
  depth = 0,
  roll,
  children,
  slot,
  needsOwn,
  needsBelow,
  changesOwn = 0,
  changesBelow = 0,
  onClose,
  moveTree,
  showing,
  onMoved,
  forceOpen = false,
  expansion,
  dnd,
  onTrail = false,
}: WorkspaceRowProps) {
  const [open, setOpenNow] = useState(() => expansion.get(row.id) ?? false);
  // What the person (or a reveal) opens or closes is kept by the list.
  const setOpen = (next: boolean) => {
    expansion.set(row.id, next);
    setOpenNow(next);
  };
  // A workspace brought into view opens its parents, once per show.
  const [shown, setShown] = useState(0);
  if (showing && showing.n !== shown && showing.path.has(row.id)) {
    setShown(showing.n);
    setOpen(true);
  }
  const rowEl = useRef<HTMLDivElement>(null);
  const scrollTo = showing?.scroll && showing.id === row.id ? showing.n : 0;
  useEffect(() => {
    if (scrollTo) rowEl.current?.scrollIntoView?.({ block: "nearest" });
  }, [scrollTo]);
  const [renaming, setRenaming] = useState(false);
  // A search opens the parents of its matches; folding one of them wins until the search changes.
  const [foldedFor, setFoldedFor] = useState<string | null>(null);
  const expanded = open || (forceOpen && foldedFor !== find);
  // A workspace with no child workspaces has nothing to open.
  const empty = !children;
  const setExpanded = (next: boolean) => {
    setOpen(next);
    setFoldedFor(!next && forceOpen ? find : null);
  };
  const needs = agents.some((a) => !!a.sessionId && waiting.has(a.sessionId));
  const inside = roll?.count ?? 0;
  // What the row's agents say, in the shared mark vocabulary: its own tabs, and while it is
  // collapsed the tabs of every workspace under it, rolled up by the one scope selector.
  const scopeIds = useMemo(
    () => (!expanded && roll?.ids.length ? [row.id, ...roll.ids] : [row.id]),
    [expanded, row.id, roll?.ids],
  );
  const { mark } = useScopeMark({ teamKey, wsIds: scopeIds });
  const slotKey = useJumpKeyText(slot ?? 0);
  // Its agents waiting on the person, by the needs-you set; collapsed, its descendants' too.
  const needsYou = needsOwn + (!expanded ? needsBelow : 0);
  const changed = changesOwn + (!expanded ? changesBelow : 0);
  const name = [
    row.name,
    row.open ? "open" : "closed",
    needsYou > 0 ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : needs && "needs you",
    slot !== undefined && slotKey,
    inside > 0 && `${inside} workspace${inside === 1 ? "" : "s"} inside`,
    inside > 0 && !expanded && !isQuietMark(mark) && `inside: ${MARK_WORDS[mark!].toLowerCase()}`,
  ]
    .filter(Boolean)
    .join(", ");
  const onKeyDown = (event: KeyboardEvent) => {
    const closeKey =
      event.key === "Delete" ||
      (event.key.toLowerCase() === "w" && hasMod(event) && event.shiftKey && !event.altKey);
    if (closeKey && row.open && !isForemanWorkspaceId(row.id)) {
      event.preventDefault();
      event.stopPropagation();
      onClose(row);
    } else if (event.key === " " && !empty) {
      event.preventDefault();
      setExpanded(!expanded);
    } else if (event.key === "F2" && row.named) {
      event.preventDefault();
      setRenaming(true);
    } else if (event.key === "ArrowRight") {
      setExpanded(true);
    } else if (event.key === "ArrowLeft") {
      // An open row closes first; a closed one hands focus to its parent's row.
      if (expanded) setExpanded(false);
      else
        rowButtonOf(
          rowEl.current?.parentElement?.parentElement?.closest<HTMLElement>("[role=treeitem]"),
        )?.focus();
    }
  };

  // Dragging: a row moves under another (dropped on its middle) or beside it (its top or bottom
  // quarter). Rests of 600 ms on a closed row open it. A drop that would put a workspace into
  // itself or its own children gets no drop cursor.
  const [dragging, setDragging] = useState(false);
  const [dropZone, setDropZone] = useState<DropZone | "refused" | null>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stopOpenTimer = () => {
    clearTimeout(openTimer.current);
    openTimer.current = undefined;
  };
  useEffect(() => stopOpenTimer, []);
  // A drag that ends over a row that refused it, or off every row, tells only the row it began
  // on; the others clear their mark when it ends anywhere.
  const marked = dropZone !== null;
  useEffect(() => {
    if (!marked) return;
    const clear = () => {
      setDropZone(null);
      stopOpenTimer();
    };
    document.addEventListener("dragend", clear);
    document.addEventListener("drop", clear);
    return () => {
      document.removeEventListener("dragend", clear);
      document.removeEventListener("drop", clear);
    };
  }, [marked]);
  const zoneAt = (event: DragEvent<HTMLElement>): DropZone => {
    const box = event.currentTarget.getBoundingClientRect();
    const at = box.height > 0 ? (event.clientY - box.top) / box.height : 0.5;
    return at < 0.25 ? "before" : at > 0.75 ? "after" : "into";
  };
  const dragHandlers = {
    draggable: !renaming,
    onDragStart: (event: DragEvent<HTMLElement>) => {
      event.dataTransfer.setData(WORKSPACE_MIME, row.id);
      event.dataTransfer.effectAllowed = "move";
      dnd.dragged.current = row.id;
      setDragging(true);
    },
    onDragEnd: () => {
      dnd.dragged.current = null;
      setDragging(false);
      setDropZone(null);
      stopOpenTimer();
    },
    onDragOver: (event: DragEvent<HTMLElement>) => {
      const id = dnd.dragged.current;
      if (!id) return;
      const zone = zoneAt(event);
      if (!dropPlacement(parentMapOf(teamKey), id, row.id, zone).ok) {
        // Not preventing the default is what shows the no-drop cursor.
        event.dataTransfer.dropEffect = "none";
        setDropZone("refused");
        stopOpenTimer();
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropZone(zone);
      if (zone !== "into" || expanded) stopOpenTimer();
      else openTimer.current ??= setTimeout(() => setOpen(true), DRAG_OPEN_MS);
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setDropZone(null);
      stopOpenTimer();
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      const id = dnd.dragged.current;
      setDropZone(null);
      stopOpenTimer();
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      dnd.drop(id, row.id, zoneAt(event));
    },
  };
  return (
    <div role="treeitem" aria-expanded={empty ? undefined : expanded} aria-label={name}>
      <div
        ref={rowEl}
        data-workspace-row={row.id}
        data-state={row.open ? "open" : "closed"}
        data-depth={depth > 0 ? depth : undefined}
        data-drop={dropZone ?? undefined}
        {...dragHandlers}
        className={cn(
          NAV_ROW,
          "relative",
          dragging && "opacity-45",
          dropZone === "into" && "cs-sidebar-drop-ring",
          (dropZone === "before" || dropZone === "after") &&
            "before:pointer-events-none before:absolute before:inset-x-0 before:h-0.5 before:bg-primary before:content-['']",
          dropZone === "before" && "before:top-0",
          dropZone === "after" && "before:bottom-0",
          current && "cs-workspace-card-selected",
          // On the trail: a bolder name and its left edge bar.
          onTrail && "cs-workspace-trail cs-edge-bar-left",
          // A closed workspace under a parent reads muted.
          depth > 0 && !row.open && "text-muted-foreground",
        )}
      >
        {empty ? (
          <span aria-hidden className="size-4 shrink-0" />
        ) : (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`${expanded ? "Hide" : "Show"} ${row.name}'s workspaces`}
            className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground"
            onClick={() => setExpanded(!expanded)}
          >
            <ChevronRight
              size={12}
              aria-hidden
              className={cn("transition-transform", expanded && "rotate-90")}
            />
          </button>
        )}
        <Layers
          size={12}
          aria-hidden
          data-workspace-icon={row.open ? "open" : "closed"}
          className={cn("shrink-0", row.open ? "text-foreground" : "text-[var(--cs-muted-fg)]")}
        />
        {renaming ? (
          <RenameInput
            name={row.name}
            onDone={(next) => {
              setRenaming(false);
              if (next && next !== row.name)
                withErrorToast(
                  nameNamedWorkspace(row.id, next).then((problem) => {
                    if (problem) throw new Error(problem);
                  }),
                  "Couldn't rename: ",
                );
            }}
          />
        ) : (
          <button
            type="button"
            data-tree-nav=""
            aria-current={current ? "page" : undefined}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
            // A click shows the workspace and changes no expansion; the chevron or Space opens it.
            onClick={() => openRow(teamKey, row)}
            onKeyDown={onKeyDown}
          >
            <span className="truncate">
              <Highlight text={row.name} find={find} />
              {row.suffix && (
                <span data-name-suffix="" className="text-[var(--cs-muted-fg)]">
                  {" · "}
                  {row.suffix}
                </span>
              )}
            </span>
          </button>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-xs">
          {row.storyId && <StoryBadge teamKey={teamKey} storyId={row.storyId} />}
          {row.open && <PartyCount teamKey={teamKey} workspaceId={row.id} />}
          {inside > 0 && !expanded ? (
            <RollUpChip roll={roll!} mark={mark} />
          ) : (
            !expanded &&
            !isQuietMark(mark) && (
              <StatusMark mark={mark!} size={ROW_ICON_PX} label={MARK_WORDS[mark!]} />
            )
          )}
          <ChangeCount count={changed} />
          {needsYou > 0 && (
            <span
              data-needs-you={needsYou}
              aria-hidden
              className="rounded-full bg-[var(--cs-status-needs)] px-1 text-[10px] font-semibold leading-4 text-background tabular-nums"
            >
              {needsYou}
            </span>
          )}
          {!row.open && agents.length > 0 && (
            <button
              type="button"
              tabIndex={-1}
              className="flex items-center gap-0.5 rounded px-0.5 text-muted-foreground hover:text-foreground"
              onClick={() => openRow(teamKey, row)}
            >
              {agents.length} running
              <ArrowRight size={11} aria-hidden />
            </button>
          )}
          <RowMenu
            teamKey={teamKey}
            row={row}
            nested={depth > 0 || row.path !== undefined}
            moveTree={moveTree}
            onRename={() => setRenaming(true)}
            onDelete={onDelete}
            onClose={onClose}
            onMoved={onMoved}
            onOpened={() => setExpanded(true)}
          />
          {row.open && !isForemanWorkspaceId(row.id) && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Close ${row.name}`}
              title={`Close ${row.name}: stops its agents`}
              data-row-close=""
              className="invisible rounded p-0.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground group-hover/ws:visible group-focus-within/ws:visible"
              onClick={(e) => {
                e.stopPropagation();
                onClose(row);
              }}
            >
              <X size={12} aria-hidden />
            </button>
          )}
          {slot !== undefined && (
            <span
              data-jump-slot={slot}
              aria-hidden
              className="w-3 text-right text-[10px] text-muted-foreground tabular-nums"
            >
              {slot}
            </span>
          )}
        </span>
      </div>
      {expanded && children && (
        <div
          role="group"
          aria-label={`${row.name}'s workspaces`}
          className={cn(indentLevel(depth + 1) > indentLevel(depth) && "pl-3")}
        >
          {children}
        </div>
      )}
    </div>
  );
});

/** How many changed files a row counts, as "±3"; nothing at 0. */
export function ChangeCount({ count }: { count: number }) {
  if (count <= 0) return null;
  const label = `${count} change${count === 1 ? "" : "s"}`;
  return (
    <span
      data-change-count={count}
      title={label}
      aria-label={label}
      className="tabular-nums text-[var(--cs-git-modified)]"
    >
      ±{count}
    </span>
  );
}

/** A collapsed workspace's roll-up: the most urgent mark among its own and its descendants'
 *  agents (a quiet one shows no mark), then how many workspaces sit under it. */
function RollUpChip({ roll, mark }: { roll: RollUp; mark: StatusMarkKind | undefined }) {
  return (
    <span
      data-rollup={roll.count}
      className="flex items-center gap-1 tabular-nums text-muted-foreground group-hover/ws:hidden group-focus-within/ws:hidden"
      title={`${roll.count} workspace${roll.count === 1 ? "" : "s"} inside`}
    >
      {!isQuietMark(mark) && (
        <StatusMark mark={mark!} size={ROW_ICON_PX} label={MARK_WORDS[mark!]} />
      )}
      {roll.count}
    </span>
  );
}

/** Names an open workspace's tile group, as its tile header does; says why when it can't. */
function renameGroup(teamKey: string, row: WorkspaceListRow, group: GroupNode, name: string): void {
  const scope = workspaceScopeOf(teamKey, row.id);
  const done = scope ? renameTileGroup(scope, group.id, name) : null;
  if (!done) toast.error("Couldn't rename: the workspace isn't on screen");
  else if (!done.ok) toast.error(`Couldn't rename: ${done.reason}`);
}

/** Brings a tile forward: shows its workspace (opening a closed one) and focuses its group on it. */
function openTile(teamKey: string, row: WorkspaceListRow, group: GroupNode, tile: TileNode): void {
  openRow(teamKey, row);
  if (!row.open || !group.id) return;
  const scope = workspaceScopeOf(teamKey, row.id);
  if (!scope) return;
  useTileCellTabs.getState().update(teamKey, (c) => activateTab(c, group.id, tile.key));
  focusTileCell(scope, group.id);
}

/** What a workspace with no groups shows: placeholder rows while its layout is read, a way to
 *  open it when it can't be, else nothing. */
function LayoutNote({
  layout,
  onOpen,
  onRetry,
}: {
  layout: WorkspaceTree["layout"];
  onOpen: () => void;
  /** Reads the layout again. */
  onRetry: () => void;
}) {
  if (layout === "loading")
    return (
      <div role="status" aria-label="Loading tiles" data-layout-skeleton="" className="py-0.5">
        {[0, 1, 2].map((n) => (
          <div key={n} className="flex h-6 items-center pl-9 pr-2">
            <span
              aria-hidden
              className="h-2.5 rounded bg-muted motion-safe:animate-pulse"
              style={{ width: `${70 - n * 15}%` }}
            />
          </div>
        ))}
      </div>
    );
  if (layout === "error")
    return (
      <p role="status" className="py-0.5 pl-9 text-xs text-muted-foreground">
        Layout unavailable ·{" "}
        <button type="button" className="underline hover:text-foreground" onClick={onRetry}>
          Retry
        </button>{" "}
        ·{" "}
        <button type="button" className="underline hover:text-foreground" onClick={onOpen}>
          Open it
        </button>
      </p>
    );
  return <OpenNote text="No tiles open" />;
}

/** The Open section's one line when it has no tiles to list. */
function OpenNote({ text }: { text: string }) {
  return (
    <p role="status" className="py-0.5 pl-3 text-xs text-muted-foreground">
      {text}
    </p>
  );
}

/** A tile group under its workspace, opening to its tiles. */
function GroupTreeRow({
  group,
  find,
  forceOpen,
  focusedCell,
  reveal,
  teamKey,
  onOpenTile,
  onRename,
}: {
  teamKey: string;
  group: GroupNode;
  find: string;
  forceOpen: boolean;
  focusedCell: string | null;
  reveal: Reveal | null;
  onOpenTile: (tile: TileNode) => void;
  /** Names the group; only an open workspace's groups can be renamed. */
  onRename?: (name: string) => void;
}): ReactNode {
  const [renaming, setRenaming] = useState(false);
  // A group holding an agent starts open: the agents are what the list is read for.
  const [open, setOpen] = useState(() => group.tiles.some((t) => t.agent));
  const expanded = open || forceOpen;
  const revealId = reveal && group.id && reveal.cell === group.id ? reveal.id : undefined;
  const [seen, setSeen] = useState<string | null>(null);
  if (revealId && revealId !== seen) {
    setSeen(revealId);
    setOpen(true);
  }
  const tiles =
    find && !group.name.toLowerCase().includes(find)
      ? group.tiles.filter((t) => t.name.toLowerCase().includes(find))
      : group.tiles;
  return (
    <div role="treeitem" aria-expanded={expanded} aria-label={`Tile group ${group.name}`}>
      {renaming && onRename ? (
        <div className={cn(NAV_ROW, "w-full gap-1.5 pl-8 text-muted-foreground")}>
          <SquareStack size={12} aria-hidden className="shrink-0" />
          <RenameInput
            name={group.name}
            label="Tile group name"
            onDone={(next) => {
              setRenaming(false);
              if (next && next !== group.name) onRename(next);
            }}
          />
        </div>
      ) : (
        <div className="group/tg relative flex items-center">
          <button
            type="button"
            data-tree-nav=""
            data-tile-group={group.id || group.name}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") setOpen(true);
              else if (e.key === "ArrowLeft") setOpen(false);
              else if (e.key === "F2" && onRename) {
                e.preventDefault();
                setRenaming(true);
              }
            }}
            className={cn(NAV_ROW, "w-full pl-8 text-left text-muted-foreground")}
            onClick={(e) => {
              setOpen(!expanded);
              if (e.altKey) setOpen(true);
            }}
            // The double-click's two clicks toggle the row back to where it was.
            onDoubleClick={onRename ? () => setRenaming(true) : undefined}
          >
            <ChevronRight
              size={12}
              aria-hidden
              className={cn("shrink-0 transition-transform", expanded && "rotate-90")}
            />
            <SquareStack size={12} aria-hidden className="shrink-0" />
            <span className="truncate">
              <Highlight text={group.name} find={find} />
            </span>
            <span
              className={cn(
                "ml-auto text-xs tabular-nums",
                onRename && "group-hover/tg:invisible group-focus-within/tg:invisible",
              )}
            >
              {group.tiles.length}
            </span>
          </button>
          {onRename && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`More for ${group.name}`}
                  className="invisible absolute right-1 rounded p-0.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground group-hover/tg:visible group-focus-within/tg:visible data-[state=open]:visible"
                >
                  <Ellipsis size={12} aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-40">
                <DropdownMenuItem onSelect={() => setRenaming(true)}>
                  Rename
                  <span className="ml-auto text-xs text-muted-foreground">F2</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      {expanded &&
        tiles.map((tile) => {
          if (tile.agent) return <AgentRow key={tile.key} teamKey={teamKey} row={tile.agent} />;
          const focused = !!group.id && group.id === focusedCell && group.active === tile.key;
          return (
            <TileButton
              key={tile.key}
              tile={tile}
              find={find}
              focused={focused}
              revealed={revealId !== undefined && reveal?.key === tile.key ? revealId : null}
              scrolls={reveal?.scroll === true}
              onOpen={() => onOpenTile(tile)}
            />
          );
        })}
    </div>
  );
}

/** One tile row. A revealed one scrolls to the centre and flashes its bar once; with reduced
 *  motion it holds a still highlight instead. */
function TileButton({
  tile,
  find,
  focused,
  revealed,
  scrolls,
  onOpen,
}: {
  tile: TileNode;
  find: string;
  focused: boolean;
  /** The id of the focus that revealed this tile, while it is the one revealed. */
  revealed: string | null;
  /** The reveal came with a workspace change, so the list scrolls to this row, once. */
  scrolls: boolean;
  onOpen: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [flashed, setFlashed] = useState<string | null>(null);
  const scrolled = useRef<string | null>(null);
  const flash = revealed !== null && flashed !== revealed;
  useEffect(() => {
    if (!revealed) return;
    if (scrolls && scrolled.current !== revealed) {
      scrolled.current = revealed;
      ref.current?.scrollIntoView?.({ block: "center" });
    }
    const timer = setTimeout(() => setFlashed(revealed), 900);
    return () => clearTimeout(timer);
  }, [revealed, scrolls]);
  return (
    <button
      ref={ref}
      type="button"
      role="treeitem"
      data-revealed={flash ? "true" : undefined}
      data-tree-nav=""
      data-tile-row={tile.key}
      data-focused={focused ? "true" : undefined}
      aria-current={focused ? "true" : undefined}
      className={cn(
        NAV_ROW,
        "w-full pl-14 text-left",
        focused && "border-l-2 border-primary bg-accent/40",
        flash && "ring-1 ring-primary motion-safe:animate-pulse",
      )}
      onClick={onOpen}
    >
      <span className="truncate">
        <Highlight text={tile.name} find={find} />
      </span>
    </button>
  );
}

/** Moves workspace `id` under `parentId` (null: to the top level) and brings it into view; a
 *  refused move says why. */
function place(
  teamKey: string,
  id: string,
  parentId: string | null,
  onMoved: (id: string) => void,
): void {
  const result = moveWorkspace(teamKey, id, parentId);
  if (result.ok) onMoved(id);
  else toast.error(result.reason);
}

function RenameInput({
  name,
  label = "Workspace name",
  onDone,
}: {
  name: string;
  label?: string;
  onDone: (name: string | null) => void;
}) {
  const [value, setValue] = useState(name);
  return (
    <input
      autoFocus
      aria-label={label}
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => onDone(value.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(value.trim() || null);
        else if (e.key === "Escape") onDone(null);
      }}
      className="min-w-0 flex-1 rounded border border-border bg-background px-1 text-[13px] outline-none"
    />
  );
}

/** The row's menu: only what fits its state (closed or open). */
function RowMenu({
  teamKey,
  row,
  nested,
  moveTree,
  onRename,
  onDelete,
  onClose,
  onMoved,
  onOpened,
}: {
  teamKey: string;
  row: WorkspaceListRow;
  /** The row sits under a parent. */
  nested: boolean;
  moveTree: readonly WorkspaceNode[];
  onRename: () => void;
  onDelete: (row: WorkspaceListRow) => void;
  onClose: (row: WorkspaceListRow) => void;
  onMoved: (id: string) => void;
  /** Opens the row, to show a child just made in it. */
  onOpened: () => void;
}) {
  const workspace = useTeamWorkspaces(teamKey).find((ws) => ws.id === row.id);
  const openLabel = openWorkspaceLabel(useViewerStore(isMainSlot));
  const linked = !!useNamedWorkspaceFolder(row.id);
  if (!row.named && !workspace && !row.storyId) return null;
  // The Foreman workspace is never duplicated (a copy would run a second Foreman), closed or
  // deleted.
  const stays = isForemanWorkspaceId(row.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More for ${row.name}`}
          className="invisible rounded p-0.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground group-hover/ws:visible group-focus-within/ws:visible data-[state=open]:visible"
        >
          <Ellipsis size={12} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {!row.open && (
          <DropdownMenuItem onSelect={() => openRow(teamKey, row)}>{openLabel}</DropdownMenuItem>
        )}
        {row.open && !stays && (
          <DropdownMenuItem onSelect={() => onClose(row)}>
            Close workspace…
            <span className="ml-auto text-xs text-muted-foreground">stops its agents</span>
          </DropdownMenuItem>
        )}
        <MoveIntoMenu
          workspaceId={row.id}
          name={row.name}
          tree={moveTree}
          onMove={(parentId) => place(teamKey, row.id, parentId, onMoved)}
        />
        {nested && (
          <DropdownMenuItem onSelect={() => place(teamKey, row.id, null, onMoved)}>
            Move to top level
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() =>
            withErrorToast(
              newNamedWorkspace(teamKey).then((id) => {
                if (!id) return;
                place(teamKey, id, row.id, onMoved);
                onOpened();
              }),
              "Couldn't make a workspace: ",
            )
          }
        >
          New workspace inside
        </DropdownMenuItem>
        {row.named && (
          <>
            <DropdownMenuItem onSelect={onRename}>
              Rename
              <span className="ml-auto text-xs text-muted-foreground">F2</span>
            </DropdownMenuItem>
            {!stays && (
              <DropdownMenuItem onSelect={() => void duplicateNamedWorkspaceTile(teamKey, row.id)}>
                Duplicate
              </DropdownMenuItem>
            )}
            {/* The folder a saved workspace owns, which its Files list is rooted at; nothing on
                disk moves. */}
            {row.named && (
              <DropdownMenuItem onSelect={() => void linkFolder(row.id)}>
                {linked ? "Link another folder…" : "Link a folder…"}
              </DropdownMenuItem>
            )}
            {row.named && linked && (
              <DropdownMenuItem onSelect={() => setNamedWorkspaceFolder(row.id, null)}>
                Unlink folder
              </DropdownMenuItem>
            )}
            {!stays && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => onDelete(row)}>
                  Delete workspace…
                </DropdownMenuItem>
              </>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Links a named workspace to a folder the person picks; a cancel changes nothing. */
async function linkFolder(id: string): Promise<void> {
  const folder = await chooseFolder("Choose the folder this workspace owns");
  if (folder) setNamedWorkspaceFolder(id, folder);
}

/** One running agent, the tile of its tab in a tile group, as the agents dock says it: face, name, status word
 *  and mark (Offline while its machine is), with its ask or progress and run time in the tooltip,
 *  and the dock's row menu. A click shows the workspace its session names with its tab selected;
 *  one whose session names none is first
 *  adopted into the current named workspace. */
const AgentRow = memo(function AgentRow({
  teamKey,
  row,
}: {
  teamKey: string;
  row: AgentSessionRow;
}) {
  const face = useTabFace(row.sessionId ?? "");
  const statusOf = useAgentStatusOf(NO_AGENTS);
  const status = statusOf(row);
  const progress = useSessionProgress(row.sessionId ?? "");
  const question = useManagedSessionStore((s) =>
    row.sessionId ? questionFor(s.pendingAsks, row.sessionId) : undefined,
  );
  const offlineMachine = useMachinesStore((s) =>
    frozenTabMachineIn(
      s.byTeam,
      isRemoteMachineId(row.machineId) ? { machineId: row.machineId } : null,
      teamKey,
    ),
  );
  const nowMs = useNow(true, 60_000);
  const [menuOpen, setMenuOpen] = useState(false);
  const [quickAnchor, setQuickAnchor] = useState<HTMLElement | null>(null);
  const { requestStop, dialog } = useAgentStop();
  const rowEl = useRef<HTMLDivElement>(null);
  const label = agentRowLabel(row);
  // The mark the Live agents list draws for this session: its status, Offline while its machine is.
  const mark = markWithAvailability(markOfAgentStatus(status), !!offlineMachine);
  const word = MARK_WORDS[mark];
  const ask =
    status === "awaiting-answer"
      ? (question ?? "Waiting for your answer")
      : status === "paused"
        ? "Waiting for your approval"
        : status === "blocked"
          ? blockedLine(progress)
          : null;
  const elapsed = formatElapsed(row.startedAtMs, nowMs);
  const tooltip = [
    `${label} · ${word}`,
    ask ?? activityLine(progress),
    offlineMachine && `${offlineMachine} is offline. CodeSense is reconnecting.`,
    elapsed && `Running ${elapsed}`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      ref={rowEl}
      className={cn(NAV_ROW, "pl-14")}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <button
        type="button"
        role="treeitem"
        data-tree-nav=""
        data-agent-row={row.handle}
        aria-label={[label, word].join(", ")}
        title={tooltip}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
        onClick={() => void showAgent(row, { teamKey })}
      >
        {face && <AgentFaceView face={face.face} size={16} tag={face.tag} />}
        <span className="truncate">{label}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{word}</span>
        <StatusMark mark={mark} size={ROW_ICON_PX} label={word} />
      </button>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`More for ${label}`}
            className="invisible shrink-0 rounded p-0.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground group-hover/ws:visible group-focus-within/ws:visible data-[state=open]:visible"
          >
            <Ellipsis size={12} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {menuOpen && (
            <AgentRowMenu
              sessionId={row.sessionId}
              onQuickView={() => {
                setMenuOpen(false);
                setQuickAnchor(rowEl.current);
              }}
              onClose={() => setMenuOpen(false)}
              onStop={() => {
                setMenuOpen(false);
                requestStop(row);
              }}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {quickAnchor && (
        <AgentQuickView
          sessionId={row.sessionId}
          anchor={quickAnchor}
          onClose={() => setQuickAnchor(null)}
        />
      )}
      {dialog}
    </div>
  );
});

/** The agents dock's row menu for one agent, resolved only while it is open. */
function AgentRowMenu({
  sessionId,
  ...actions
}: {
  sessionId: string | null | undefined;
  onQuickView: () => void;
  onClose: () => void;
  onStop: () => void;
}) {
  return <HostAgentRowMenu target={useHostAgentMenu(sessionId)} {...actions} />;
}

/** The dock's quick view of one agent's terminal, from its row menu. */
function AgentQuickView({
  sessionId,
  anchor,
  onClose,
}: {
  sessionId: string | null | undefined;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  return (
    <HostAgentPopover target={useHostAgentMenu(sessionId)} anchor={anchor} onClose={onClose} />
  );
}

/** The workspace view's Open section: the current workspace's tile groups and their tiles, its
 *  agents among them, as its row in the list shows them. */
export function CurrentWorkspaceTiles({ teamKey }: { teamKey: string }) {
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  const workspaces = useTeamWorkspaces(teamKey);
  const named = useNamedWorkspaces();
  const ws = workspaces.find((w) => w.id === activeId);
  const saved = named.find((n) => n.id === activeId);
  const input = ws ? openWorkspaceInput(ws) : undefined;
  const row = useMemo<WorkspaceListRow | null>(
    () =>
      activeId && (input || saved)
        ? {
            id: activeId,
            name: saved?.name ?? input!.name,
            open: true,
            named: !!saved,
            kind: saved ? "named" : input?.storyId ? "story" : "scratch",
            storyId: saved?.storyId ?? input?.storyId,
            lastOpenedAtMs: 0,
            lastUsedAtMs: 0,
          }
        : null,
    [activeId, input, saved],
  );
  const treeRows = useMemo(
    () =>
      row
        ? [{ id: row.id, name: row.name, open: true, tabs: saved?.tabs, storyId: row.storyId }]
        : [],
    [row, saved?.tabs],
  );
  const loaded = useWorkspaceTrees(teamKey, treeRows);
  const nodes = useAgentListNodes(teamKey);
  const agents = useMemo(() => agentsByWorkspace(placeAgents(nodes)), [nodes]);
  const reveal = useReveal(teamKey, activeId);
  const scope = activeId ? workspaceScopeOf(teamKey, activeId) : null;
  const focusedCell = useTileFocus((s) => (scope ? (s.byTeam[scope]?.focused ?? activeId!) : null));
  const own = row ? loaded.get(row.id) : undefined;
  const groups = useMemo(
    () => (own && row ? placeAgentsInGroups(own.groups, agents.get(row.id) ?? NO_AGENTS) : []),
    [own, row, agents],
  );
  const treeEl = useRef<HTMLDivElement>(null);
  useRovingTree(treeEl);
  // A workspace no area shows reads its own layout file, once per file; a read that fails, or
  // never answers in time, can be read again.
  const fileKey = own?.fileKey;
  const rowId = row?.id;
  useEffect(() => {
    if (fileKey && rowId) loadStoredLayout(fileKey, rowId);
  }, [fileKey, rowId]);
  if (!row) return <OpenNote text="No workspace open" />;
  return (
    <div
      ref={treeEl}
      role="tree"
      aria-label={`${row.name}'s tiles`}
      data-testid="workspace-open-tiles"
      onKeyDown={moveInTree}
    >
      {groups.length === 0 && own && (
        <LayoutNote
          layout={own.layout}
          onOpen={() => openRow(teamKey, row)}
          onRetry={() => own.fileKey && loadStoredLayout(own.fileKey, row.id)}
        />
      )}
      {groups.map((group) => (
        <GroupTreeRow
          key={group.id || group.name}
          group={group}
          find=""
          forceOpen={false}
          focusedCell={focusedCell}
          reveal={reveal}
          teamKey={teamKey}
          onOpenTile={(tile) => openTile(teamKey, row, group, tile)}
          onRename={group.id ? (name) => renameGroup(teamKey, row, group, name) : undefined}
        />
      ))}
    </div>
  );
}
