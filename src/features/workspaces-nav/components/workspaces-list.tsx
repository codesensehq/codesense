// SPDX-License-Identifier: MIT
/**
 * The left nav's Workspaces view: what's open, saved and unsaved. Open rows come first, then
 * saved ones by last use. A workspace's icon is in the foreground colour while it is open and
 * muted while it is closed; "Unsaved" is a word in amber that turns into Save… on hover. A
 * workspace opens to its tile groups, and its running agents are tiles in them; below them, after
 * a separator, come its child workspaces, which open the same way.
 */
import {
  ArrowRight,
  ChevronRight,
  Ellipsis,
  Layers,
  Plus,
  Search,
  SquareStack,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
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
import { closeChip } from "@/features/viewer/components/open-work-strip";
import { useTabFace } from "@/features/viewer/components/terminal-tab-bar";
import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import {
  projectedAgentStatus,
  useAgentStatusOf,
} from "@/features/viewer/hooks/use-agent-status-of";
import { teamPlace, useWaitingSessions } from "@/features/viewer/hooks/use-waiting-set";
import { useAgentListNodes } from "@/features/viewer/lib/agent-list-projection";
import { activityLine } from "@/features/viewer/lib/agent-list-search";
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import { agentRowLabel, formatElapsed } from "@/features/viewer/lib/agent-row-presentation";
import { useSessionProgress } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import { leaveGroupFor } from "@/features/viewer/lib/group-menu";
import {
  closeNamedWorkspaceTile,
  deleteNamedWorkspaceTile,
  duplicateNamedWorkspaceTile,
  nameNamedWorkspace,
  newNamedWorkspace,
  openSavedNamedWorkspace,
  showInPrimaryArea,
} from "@/features/viewer/lib/named-workspaces-app";
import {
  isMainSlot,
  newWorkspaceLabel,
  openWorkspaceLabel,
} from "@/features/viewer/lib/terminal-column";
import { useOpensInBottom } from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import { showAgent } from "@/features/viewer/lib/show-agent";
import { storyPageKey } from "@/features/viewer/lib/story-workspace";
import { focusTileCell, openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { useTreeStoryStatusById } from "@/features/viewer/lib/team-surface-store";
import { cn } from "@/lib/utils";
import { StatusMark } from "@/shared/components/status-mark";
import { useNow } from "@/shared/hooks/use-now";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { questionFor } from "@/shared/lib/managed-session";
import { UNDER_PANEL_PAD } from "@/shared/lib/panel-behaviour";
import { basename } from "@/shared/lib/path";
import { markOfAgentStatus, markWithAvailability } from "@/shared/lib/status-mark";
import { agentStatusWord } from "@/shared/lib/terminal-dot-words";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import { useSubagentsOpen } from "@/shared/stores/agent-state-store";
import { saveNamedWorkspace, useNamedWorkspaces } from "@/shared/stores/named-workspaces";
import { useStatusState } from "@/shared/stores/status-taxonomy-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useWorkspaceUse } from "@/shared/stores/workspace-use";
import { activateTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import {
  agentsByWorkspace,
  buildWorkspaceList,
  parseWorkspaceQuery,
  type PlacedAgent,
  RECENT_LIMIT,
  type UsedAt,
  type WorkspaceListRow,
  type WorkspaceNode,
  type WorkspaceSort,
  whenText,
} from "../lib/workspace-list-model";
import {
  migrateWorkspaceGroups,
  moveWorkspace,
  parentMapOf,
  useParentMap,
} from "../lib/workspace-placement";
import {
  ancestors,
  childrenOf,
  indentLevel,
  rollUp,
  strongestMark,
  type RollMark,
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
import { loadStoredLayout } from "../lib/stored-layouts";
import { NAV_ROW } from "./nav-row";
import { MoveIntoMenu } from "./workspace-move-menu";

const SORTS: readonly WorkspaceSort[] = ["recent", "open", "name"];
const SORT_LABEL: Record<WorkspaceSort, string> = {
  recent: "Recent",
  open: "Open first",
  name: "Name",
};
const sortKey = (teamKey: string) => `codesense.workspaces-sort.${teamKey}`;

/** The list's sort, kept per team across remounts. */
function useSortChoice(teamKey: string): [WorkspaceSort, (sort: WorkspaceSort) => void] {
  const [sort, set] = useState<WorkspaceSort>(() => {
    try {
      const saved = localStorage.getItem(sortKey(teamKey));
      return SORTS.find((s) => s === saved) ?? "recent";
    } catch {
      return "recent";
    }
  });
  return [
    sort,
    (next) => {
      set(next);
      try {
        localStorage.setItem(sortKey(teamKey), next);
      } catch {
        // Not kept; the choice still holds for this mount.
      }
    },
  ];
}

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
const NO_TREE: WorkspaceTree = { groups: [], layout: "loading" };

/** ↑ and ↓ move focus between the tree's rows (workspaces, groups and tiles, agents among them). */
function moveInTree(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  if ((event.target as HTMLElement).closest("input, [role=menu]")) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-tree-nav]")];
  const at = items.indexOf((event.target as HTMLElement).closest("[data-tree-nav]") as HTMLElement);
  const next = items[event.key === "ArrowDown" ? at + 1 : at - 1];
  if (!next) return;
  event.preventDefault();
  next.focus();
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
}

function useReveal(teamKey: string, activeId: string | undefined): Reveal | null {
  const scope = activeId ? workspaceScopeOf(teamKey, activeId) : null;
  const cell = useTileFocus((s) => (scope ? (s.byTeam[scope]?.focused ?? null) : null));
  const key = useTileCellTabs((s) =>
    cell ? tabsOf(cellsOfTeam(s.byTeam, teamKey), cell).active : null,
  );
  return useMemo(
    () =>
      activeId && cell && key
        ? { id: `${activeId}|${cell}|${key}`, workspaceId: activeId, cell, key }
        : null,
    [activeId, cell, key],
  );
}

/** Every running agent of the team with the workspace its tab sits in. */
function placeAgents(nodes: readonly AgentTreeNode[]): PlacedAgent<AgentSessionRow>[] {
  const out: PlacedAgent<AgentSessionRow>[] = [];
  const walk = (list: readonly AgentTreeNode[]) => {
    for (const node of list) {
      if (node.row.alive && !node.scopeContext)
        out.push({ workspaceId: node.workspace?.id ?? null, agent: node.row });
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

export function WorkspacesList({ teamKey }: { teamKey: string }) {
  const named = useNamedWorkspaces();
  const workspaces = useTeamWorkspaces(teamKey);
  const parents = useParentMap(teamKey);
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useSortChoice(teamKey);
  const [showAll, setShowAll] = useState(false);
  const usedRecord = useWorkspaceUse((s) => s.usedAt);
  const usedAt = useMemo<UsedAt>(() => new Map(Object.entries(usedRecord)), [usedRecord]);
  const [frozen, setFrozen] = useState<UsedAt | null>(null);
  const holds = useRef({ pointer: false, focus: false });
  const openWorkspaces = useMemo(
    () =>
      workspaces.map((ws) => ({
        id: ws.id,
        name: ws.storyId ?? ws.storyTitle ?? (basename(ws.cwd) || undefined) ?? ws.id,
        cwd: ws.cwd,
        storyId: ws.storyId,
        storyTitle: ws.storyTitle,
        storyFilePath: ws.kind === "story" ? ws.storyFilePath : undefined,
      })),
    [workspaces],
  );
  const nodes = useAgentListNodes(teamKey);
  const agents = useMemo(() => agentsByWorkspace(placeAgents(nodes)), [nodes]);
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
    ];
  }, [named, openWorkspaces]);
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
  // A search looks inside every workspace, so it reads the layouts not yet read.
  const searchingTiles = parseWorkspaceQuery(query).text !== "";
  useEffect(() => {
    if (!searchingTiles) return;
    for (const [id, tree] of loaded) if (tree.fileKey) loadStoredLayout(tree.fileKey, id, false);
  }, [searchingTiles, loaded]);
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
        parents,
        query,
        sort,
        agentNames,
        tileNames,
        usedAt,
        frozen,
      }),
    [named, openWorkspaces, parents, query, sort, agentNames, tileNames, usedAt, frozen],
  );
  const find = parseWorkspaceQuery(query).text;
  const reveal = useReveal(teamKey, activeId);
  const waiting = useWaitingSessions(teamPlace(teamKey));
  const [deleting, setDeleting] = useState<WorkspaceListRow | null>(null);
  const deletingKids = deleting ? childrenOf(parents, deleting.id).length : 0;

  // The groups the old list drew as sections become parent workspaces, once per repo.
  useEffect(() => {
    withErrorToast(migrateWorkspaceGroups(teamKey), "Couldn't move your workspace groups: ");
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
  useEffect(() => {
    if (activeId) show(activeId, false);
  }, [activeId, show]);
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => setShowing(null), 1500);
    return () => clearTimeout(timer);
  }, [showing]);

  // What each workspace says to its parents: an agent needs the person, or one is working.
  const existing = useMemo(
    () => new Set([...named.map((n) => n.id), ...openWorkspaces.map((w) => w.id)]),
    [named, openWorkspaces],
  );
  const ownMark = useCallback(
    (id: string): RollMark | undefined => {
      let mark: RollMark | undefined;
      for (const agent of agents.get(id) ?? NO_AGENTS) {
        if (agent.sessionId && waiting.has(agent.sessionId)) return "needs";
        const kind = markOfAgentStatus(projectedAgentStatus(agent));
        if (kind === "thinking" || kind === "tool") mark = "working";
      }
      return mark;
    },
    [agents, waiting],
  );

  const rowProps = (row: WorkspaceListRow) => ({
    teamKey,
    row,
    current: row.id === activeId,
    agents: agents.get(row.id) ?? NO_AGENTS,
    waiting,
    onDelete: setDeleting,
    tree: trees.get(row.id) ?? NO_TREE,
    find,
    reveal: reveal?.workspaceId === row.id ? reveal : null,
    moveTree: model.moveTree,
    showing,
    onMoved: (id: string) => show(id, true),
    forceOpen: model.forcedOpen.has(row.id),
  });
  /** A top-level or nested row with its child workspaces under it. */
  const renderNode = (node: WorkspaceNode, depth = 0): ReactNode => (
    <WorkspaceRow
      key={node.row.id}
      {...rowProps(node.row)}
      depth={depth}
      roll={rollUp(parents, node.row.id, ownMark, (id) => existing.has(id))}
    >
      {node.children.length > 0 ? node.children.map((child) => renderNode(child, depth + 1)) : null}
    </WorkspaceRow>
  );
  const newLabel = newWorkspaceLabel(useOpensInBottom());
  const newWorkspace = () =>
    withErrorToast(newNamedWorkspace(teamKey), "Couldn't make a workspace: ");
  const searching = query.trim() !== "";
  const limited = sort === "recent" && !showAll && !searching && model.flat.length > RECENT_LIMIT;
  const shownFlat = limited ? model.flat.slice(0, RECENT_LIMIT) : model.flat;
  const openSection = (
    <SectionHead
      label={sort === "open" ? "Open" : SORT_LABEL[sort]}
      count={sort === "open" ? model.open.length : model.flat.length}
    >
      <button
        type="button"
        aria-label={newLabel}
        title={newLabel}
        className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground"
        onClick={newWorkspace}
      >
        <Plus size={12} aria-hidden />
      </button>
    </SectionHead>
  );

  return (
    <div
      data-testid="workspaces-list"
      className="flex min-h-0 flex-1 flex-col"
      onPointerEnter={() => hold("pointer", true)}
      onPointerLeave={() => hold("pointer", false)}
      onFocusCapture={() => hold("focus", true)}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold("focus", false);
      }}
    >
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-xs">
          <Search size={12} aria-hidden className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder="Find a workspace"
            aria-label="Find a workspace"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
        <button
          type="button"
          data-testid="workspaces-sort"
          aria-label={`Sorted by ${SORT_LABEL[sort]}; change the sort`}
          title="Recent, Open first or Name. Rows hold their place while you point at the list."
          className="h-7 shrink-0 rounded px-1.5 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
          onClick={() => setSort(SORTS[(SORTS.indexOf(sort) + 1) % SORTS.length])}
        >
          {SORT_LABEL[sort]}
        </button>
      </div>
      <div
        role="tree"
        aria-label="Workspaces"
        onKeyDown={moveInTree}
        className={`min-h-0 flex-1 overflow-y-auto px-1.5 pb-2 ${UNDER_PANEL_PAD}`}
      >
        {model.noMatch ? (
          <EmptyNote
            title={`No workspace matches “${query.trim()}”`}
            body="Search looks at names, tiles and linked stories; agent:‹name› and kind:story, named or scratch narrow it."
          />
        ) : (
          <>
            {sort === "open" ? (
              <>
                {openSection}
                {model.openRoots.map((node) => renderNode(node))}
                {model.savedRoots.length > 0 && (
                  <SectionHead label="Saved" count={model.savedRoots.length} />
                )}
                {model.savedRoots.map((node) => renderNode(node))}
              </>
            ) : sort === "name" || searching ? (
              <>
                {openSection}
                {model.roots.map((node) => renderNode(node))}
              </>
            ) : (
              <>
                {openSection}
                {shownFlat.map((row) => (
                  <WorkspaceRow key={row.id} {...rowProps(row)} showPath />
                ))}
                {limited && (
                  <button
                    type="button"
                    data-testid="workspaces-show-all"
                    className="ml-1 mt-1 h-6 rounded px-1.5 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
                    onClick={() => setShowAll(true)}
                  >
                    Show all ({model.flat.length})
                  </button>
                )}
                {showAll && sort === "recent" && model.flat.length > RECENT_LIMIT && !searching && (
                  <button
                    type="button"
                    className="ml-1 mt-1 h-6 rounded px-1.5 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
                    onClick={() => setShowAll(false)}
                  >
                    Show recent only
                  </button>
                )}
              </>
            )}
            {model.flat.length === 0 && (
              <EmptyNote
                title="No saved workspaces yet"
                body="Press + to make one, or ask the Foreman to build one."
              />
            )}
          </>
        )}
      </div>
      <ConfirmActionDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete “${deleting?.name ?? ""}”?`}
        description={`The layout is forgotten. Its agents keep their chats under their roles, and no files are touched.${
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
          // An open one closes first; its agents keep running.
          withErrorToast(
            deleteNamedWorkspaceTile(teamKey, row.id),
            "Couldn't delete the workspace: ",
          );
        }}
        testId="workspace-delete-confirm"
      />
    </div>
  );
}

function SectionHead({
  label,
  count,
  children,
}: {
  label: string;
  count: number;
  children?: React.ReactNode;
}) {
  return (
    <div className="mt-1 flex h-6 items-center gap-1.5 px-1 text-xs font-semibold text-muted-foreground">
      <span>{label}</span>
      <span className="font-medium tabular-nums">{count}</span>
      {children}
    </div>
  );
}

function EmptyNote({ title, body }: { title: string; body: string }) {
  return (
    <div role="status" className="px-2 py-3 text-xs">
      <p className="font-medium">{title}</p>
      <p className="text-muted-foreground">{body}</p>
    </div>
  );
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

interface WorkspaceRowProps {
  teamKey: string;
  row: WorkspaceListRow;
  current: boolean;
  agents: readonly AgentSessionRow[];
  waiting: ReadonlySet<string>;
  onDelete: (row: WorkspaceListRow) => void;
  /** The workspace's tile groups and tiles, agents among them, and whether they are known. */
  tree: WorkspaceTree;
  /** The search's free text, marked where it matches. */
  find: string;
  /** The focused tile, when it is in this workspace. */
  reveal: Reveal | null;
  /** How many levels down the row sits: 0 at the top level. */
  depth?: number;
  /** What its child workspaces say while it is collapsed. */
  roll?: RollUp;
  /** Its child workspaces' rows, shown below its tiles, after a separator. */
  children?: ReactNode;
  /** Recent's muted suffix: the parents' names. */
  showPath?: boolean;
  /** Every workspace as a tree, for "Move into". */
  moveTree: readonly WorkspaceNode[];
  /** The workspace the list is bringing into view. */
  showing: Showing | null;
  /** Called with a workspace id once it has moved, to bring it into view. */
  onMoved: (id: string) => void;
  /** A search opens the row: a match is under it. */
  forceOpen?: boolean;
}

/** Shows a row's workspace in the window's primary area, opening a saved one first; an open one
 *  another area shows moves there. */
function openRow(teamKey: string, row: WorkspaceListRow): void {
  if (row.named && !row.open) {
    withErrorToast(openSavedNamedWorkspace(teamKey, row.id), "Couldn't open the workspace: ");
    return;
  }
  leaveGroupFor(teamKey, row.id);
  showInPrimaryArea(teamKey, row.id);
  activateAndFocusTrayWorkspace(teamKey, row.id);
}

const WorkspaceRow = memo(function WorkspaceRow({
  teamKey,
  row,
  current,
  agents,
  waiting,
  onDelete,
  tree,
  find,
  reveal,
  depth = 0,
  roll,
  children,
  showPath = false,
  moveTree,
  showing,
  onMoved,
  forceOpen = false,
}: WorkspaceRowProps) {
  const { groups } = tree;
  const [open, setOpen] = useState(false);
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
  // A focused tile in this workspace opens it, once per focus; the person can close it again.
  const [seen, setSeen] = useState<string | null>(null);
  if (reveal && reveal.id !== seen) {
    setSeen(reveal.id);
    setOpen(true);
  }
  const [all, setAll] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // A search opens the rows whose tiles match; clearing it puts back what was open.
  const hits = find ? groups.filter((g) => groupMatches(g, find)) : [];
  const forced = hits.length > 0;
  const expanded = open || forced || forceOpen;
  // A workspace no area shows reads its own layout when its row opens.
  const fileKey = expanded ? tree.fileKey : undefined;
  useEffect(() => {
    if (fileKey) loadStoredLayout(fileKey, row.id);
  }, [fileKey, row.id]);
  const setExpanded = (next: boolean) => {
    setOpen(next);
    if (!next) setAll(false);
  };
  const shownGroups = forced ? hits : groups;
  const scope = current && row.open ? workspaceScopeOf(teamKey, row.id) : null;
  // With no tile focused in the store, the active workspace's own tile has focus.
  const focusedCell = useTileFocus((s) => (scope ? (s.byTeam[scope]?.focused ?? row.id) : null));
  const needs = agents.some((a) => !!a.sessionId && waiting.has(a.sessionId));
  const unsaved = row.named && !row.saved;
  const inside = roll?.count ?? 0;
  const name = [
    row.name,
    row.open ? "open" : "saved, not open",
    unsaved && "unsaved",
    needs && "needs you",
    inside > 0 && `${inside} workspace${inside === 1 ? "" : "s"} inside`,
    roll?.mark === "needs" && "one needs you",
  ]
    .filter(Boolean)
    .join(", ");
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "F2" && row.named) {
      event.preventDefault();
      setRenaming(true);
    } else if (event.key === "ArrowRight") {
      setExpanded(true);
      if (event.altKey) setAll(true);
    } else if (event.key === "ArrowLeft") {
      setExpanded(false);
    }
  };
  return (
    <div role="treeitem" aria-expanded={expanded} aria-label={name}>
      <div
        ref={rowEl}
        data-workspace-row={row.id}
        data-state={unsaved ? "unsaved" : row.open ? "open" : "saved"}
        data-depth={depth > 0 ? depth : undefined}
        className={cn(
          NAV_ROW,
          current && "cs-workspace-card-selected",
          focusedCell && "border-l-2 border-primary",
          // A closed workspace under a parent reads muted.
          depth > 0 && !row.open && "text-muted-foreground",
        )}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? `Hide ${row.name}'s tiles` : `Show ${row.name}'s tiles`}
          className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground"
          onClick={(e) => {
            setExpanded(!expanded);
            if (e.altKey) setAll(!expanded);
          }}
        >
          <ChevronRight
            size={12}
            aria-hidden
            className={cn("transition-transform", expanded && "rotate-90")}
          />
        </button>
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
            onClick={(e) => {
              openRow(teamKey, row);
              setExpanded(!expanded);
              if (e.altKey) setAll(!expanded);
            }}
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
              {showPath && row.path && (
                <span data-name-path="" className="text-[var(--cs-muted-fg)]">
                  {" · "}
                  {row.path}
                </span>
              )}
            </span>
          </button>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-xs">
          {row.storyId && <StoryBadge teamKey={teamKey} storyId={row.storyId} />}
          {inside > 0 && !expanded ? (
            <RollUpChip roll={roll!} needs={needs} />
          ) : (
            needs && !expanded && <StatusMark mark="question" size="sm" />
          )}
          {unsaved && (
            <>
              <span className="rounded border border-dashed border-muted-foreground px-1 text-muted-foreground group-hover/ws:hidden">
                Unsaved
              </span>
              <button
                type="button"
                className="hidden rounded px-1 text-muted-foreground hover:bg-accent/40 group-hover/ws:inline"
                onClick={() => save(row.id)}
              >
                Save…
              </button>
            </>
          )}
          {row.madeBy && <MadeBy session={row.madeBy} />}
          {!row.open && agents.length > 0 && (
            <button
              type="button"
              tabIndex={-1}
              className="flex items-center gap-0.5 rounded px-0.5 text-muted-foreground hover:text-foreground"
              onClick={() => setExpanded(!expanded)}
            >
              {agents.length} running
              <ArrowRight size={11} aria-hidden />
            </button>
          )}
          {!row.madeBy && !unsaved && agents.length === 0 && row.lastUsedAtMs > 0 && (
            <span
              className="text-muted-foreground tabular-nums group-hover/ws:hidden"
              title={new Date(row.lastUsedAtMs).toLocaleString()}
            >
              {whenText(row.lastUsedAtMs)}
            </span>
          )}
          <RowMenu
            teamKey={teamKey}
            row={row}
            nested={depth > 0 || row.path !== undefined}
            moveTree={moveTree}
            onRename={() => setRenaming(true)}
            onDelete={onDelete}
            onMoved={onMoved}
            onOpened={() => setExpanded(true)}
          />
        </span>
      </div>
      {expanded && (
        <div role="group" aria-label={`${row.name}'s tiles`}>
          {groups.length === 0 && (
            <LayoutNote layout={tree.layout} onOpen={() => openRow(teamKey, row)} />
          )}
          {shownGroups.map((group) => (
            <GroupTreeRow
              key={group.id || group.name}
              group={group}
              find={find}
              forceOpen={all || (forced && hits.includes(group))}
              focusedCell={focusedCell}
              reveal={reveal}
              teamKey={teamKey}
              waiting={waiting}
              onOpenTile={(tile) => openTile(teamKey, row, group, tile)}
            />
          ))}
        </div>
      )}
      {expanded && children && (
        <>
          <div
            role="separator"
            data-nested-separator=""
            className="my-0.5 ml-5 mr-1 h-px bg-border"
          />
          <div
            role="group"
            aria-label={`${row.name}'s workspaces`}
            className={cn(indentLevel(depth + 1) > indentLevel(depth) && "pl-3")}
          >
            {children}
          </div>
        </>
      )}
    </div>
  );
});

/** A collapsed workspace's roll-up: the strongest mark among its descendants (its own question
 *  counts too), then how many workspaces sit under it. */
function RollUpChip({ roll, needs }: { roll: RollUp; needs: boolean }) {
  const mark = strongestMark(roll.mark, needs ? "needs" : undefined);
  return (
    <span
      data-rollup={roll.count}
      className="flex items-center gap-1 tabular-nums text-muted-foreground"
      title={`${roll.count} workspace${roll.count === 1 ? "" : "s"} inside`}
    >
      {mark && <StatusMark mark={mark === "needs" ? "question" : "thinking"} size="sm" />}
      {roll.count}
    </span>
  );
}

const groupMatches = (g: GroupNode, find: string) =>
  g.name.toLowerCase().includes(find) || g.tiles.some((t) => t.name.toLowerCase().includes(find));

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
 *  open it when it can't be, else that it has no tiles. */
function LayoutNote({ layout, onOpen }: { layout: WorkspaceTree["layout"]; onOpen: () => void }) {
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
        <button type="button" className="underline hover:text-foreground" onClick={onOpen}>
          Open it
        </button>
      </p>
    );
  return <p className="py-0.5 pl-9 text-xs text-muted-foreground">No tiles</p>;
}

/** A tile group under its workspace, opening to its tiles. */
function GroupTreeRow({
  group,
  find,
  forceOpen,
  focusedCell,
  reveal,
  teamKey,
  waiting,
  onOpenTile,
}: {
  teamKey: string;
  waiting: ReadonlySet<string>;
  group: GroupNode;
  find: string;
  forceOpen: boolean;
  focusedCell: string | null;
  reveal: Reveal | null;
  onOpenTile: (tile: TileNode) => void;
}): ReactNode {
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
      <button
        type="button"
        data-tree-nav=""
        data-tile-group={group.id || group.name}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") setOpen(true);
          else if (e.key === "ArrowLeft") setOpen(false);
        }}
        className={cn(NAV_ROW, "w-full pl-8 text-left text-muted-foreground")}
        onClick={(e) => {
          setOpen(!expanded);
          if (e.altKey) setOpen(true);
        }}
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
        <span className="ml-auto text-xs tabular-nums">{group.tiles.length}</span>
      </button>
      {expanded &&
        tiles.map((tile) => {
          if (tile.agent)
            return <AgentRow key={tile.key} teamKey={teamKey} row={tile.agent} waiting={waiting} />;
          const focused = !!group.id && group.id === focusedCell && group.active === tile.key;
          return (
            <TileButton
              key={tile.key}
              tile={tile}
              find={find}
              focused={focused}
              revealed={revealId !== undefined && reveal?.key === tile.key ? revealId : null}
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
  onOpen,
}: {
  tile: TileNode;
  find: string;
  focused: boolean;
  /** The id of the focus that revealed this tile, while it is the one revealed. */
  revealed: string | null;
  onOpen: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [flashed, setFlashed] = useState<string | null>(null);
  const flash = revealed !== null && flashed !== revealed;
  useEffect(() => {
    if (!revealed) return;
    ref.current?.scrollIntoView?.({ block: "center" });
    const timer = setTimeout(() => setFlashed(revealed), 900);
    return () => clearTimeout(timer);
  }, [revealed]);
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

const save = (id: string) => withErrorToast(saveNamedWorkspace(id), "Couldn't save: ");

function MadeBy({ session }: { session: string }) {
  const face = useTabFace(session);
  return (
    <span className="text-muted-foreground italic">by {face?.names.primary ?? "an agent"}</span>
  );
}

function RenameInput({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(name);
  return (
    <input
      autoFocus
      aria-label="Workspace name"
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

/** The row's menu: only what fits its state (saved and closed, open, or unsaved). */
function RowMenu({
  teamKey,
  row,
  nested,
  moveTree,
  onRename,
  onDelete,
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
  onMoved: (id: string) => void;
  /** Opens the row, to show a child just made in it. */
  onOpened: () => void;
}) {
  const workspace = useTeamWorkspaces(teamKey).find((ws) => ws.id === row.id);
  const openLabel = openWorkspaceLabel(useViewerStore(isMainSlot));
  if (!row.named && !workspace) return null;
  const unsaved = row.named && !row.saved;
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
        {unsaved && <DropdownMenuItem onSelect={() => save(row.id)}>Save…</DropdownMenuItem>}
        {row.open && unsaved && !stays && (
          <DropdownMenuItem onSelect={() => void closeNamedWorkspaceTile(teamKey, row.id)}>
            Close…
          </DropdownMenuItem>
        )}
        {row.open && !unsaved && !stays && (
          <DropdownMenuItem
            onSelect={() =>
              row.named
                ? void closeNamedWorkspaceTile(teamKey, row.id)
                : workspace && void closeChip(teamKey, workspace)
            }
          >
            Close
            <span className="ml-auto text-xs text-muted-foreground">agents keep running</span>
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
            {!unsaved && !stays && (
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

/** One running agent, the tile of its tab in a tile group, as the agents dock says it: face, name, status word
 *  and mark (Offline while its machine is), with its ask or progress and run time in the tooltip,
 *  and the dock's row menu. A click shows the workspace its session names with its tab selected;
 *  one whose session names none is first
 *  adopted into the current named workspace. */
const AgentRow = memo(function AgentRow({
  teamKey,
  row,
  waiting,
}: {
  teamKey: string;
  row: AgentSessionRow;
  waiting: ReadonlySet<string>;
}) {
  const face = useTabFace(row.sessionId ?? "");
  const statusOf = useAgentStatusOf(NO_AGENTS);
  const status = statusOf(row);
  const subagents = useSubagentsOpen(row.sessionId);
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
  const needs = !!row.sessionId && waiting.has(row.sessionId);
  const mark = needs
    ? "question"
    : markWithAvailability(markOfAgentStatus(status), !!offlineMachine);
  const word = mark === "offline" ? "Offline" : agentStatusWord(status, subagents);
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
        aria-label={[label, needs ? "needs you" : word].join(", ")}
        title={tooltip}
        className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
        onClick={() => void showAgent(row, { teamKey })}
      >
        {face && <AgentFaceView face={face.face} size={16} tag={face.tag} />}
        <span className="truncate">{label}</span>
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{word}</span>
        <StatusMark mark={mark} size="sm" />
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
