// SPDX-License-Identifier: MIT
/**
 * The left nav's Workspaces view: what's open, saved and unsaved. Open rows come first, then
 * saved ones by last use, each group's members under its header. A green dot means open in the
 * window, a hollow one saved and closed; "Unsaved" is a word in amber that turns into Save…
 * on hover. A row's arrow shows its running agents, and agents in no workspace get their own row.
 */
import { ArrowRight, BookOpen, ChevronRight, Ellipsis, Layers, Plus, Search } from "lucide-react";
import { memo, useMemo, useRef, useState, type KeyboardEvent } from "react";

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
import { useGroupKeyText } from "@/features/viewer/components/group-menu-button";
import { useTabFace } from "@/features/viewer/components/terminal-tab-bar";
import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useAgentStatusOf } from "@/features/viewer/hooks/use-agent-status-of";
import { teamPlace, useWaitingSessions } from "@/features/viewer/hooks/use-waiting-set";
import { useAgentListNodes } from "@/features/viewer/lib/agent-list-projection";
import { activityLine } from "@/features/viewer/lib/agent-list-search";
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import { agentRowLabel, formatElapsed } from "@/features/viewer/lib/agent-row-presentation";
import { useSessionProgress } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { activateAndFocusTrayWorkspace } from "@/features/viewer/lib/focus-cascade";
import { leaveGroupFor, switchToGroup } from "@/features/viewer/lib/group-menu";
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
import { useTreeStoryStatus } from "@/features/viewer/lib/team-surface-store";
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
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { shownGroupsOf, useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import {
  agentsByWorkspace,
  buildWorkspaceList,
  type PlacedAgent,
  type WorkspaceListRow,
  type WorkspaceSort,
  whenText,
} from "../lib/workspace-list-model";

const NO_AGENTS: readonly AgentSessionRow[] = [];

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

const ROW =
  "group/ws flex h-7 min-w-0 items-center gap-1.5 rounded px-1 text-[13px] hover:bg-accent/40 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-inset";

export function WorkspacesList({ teamKey }: { teamKey: string }) {
  const named = useNamedWorkspaces();
  const workspaces = useTeamWorkspaces(teamKey);
  const groups = useViewerStore((s) => shownGroupsOf(s, teamKey));
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<WorkspaceSort>("recent");
  const openWorkspaces = useMemo(
    () =>
      workspaces.map((ws) => ({
        id: ws.id,
        name: ws.storyId ?? ws.storyTitle ?? (basename(ws.cwd) || undefined) ?? ws.id,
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
  const model = useMemo(
    () => buildWorkspaceList({ named, openWorkspaces, groups, query, sort, agentNames }),
    [named, openWorkspaces, groups, query, sort, agentNames],
  );
  const waiting = useWaitingSessions(teamPlace(teamKey));
  const [deleting, setDeleting] = useState<WorkspaceListRow | null>(null);

  const rowProps = (row: WorkspaceListRow) => ({
    teamKey,
    row,
    current: row.id === activeId,
    agents: agents.get(row.id) ?? NO_AGENTS,
    waiting,
    onDelete: setDeleting,
  });
  const newLabel = newWorkspaceLabel(useOpensInBottom());
  const newWorkspace = () =>
    withErrorToast(newNamedWorkspace(teamKey), "Couldn't make a workspace: ");
  const loose = agents.get(null) ?? NO_AGENTS;
  const searching = query.trim() !== "";

  return (
    <div data-testid="workspaces-list" className="flex min-h-0 flex-1 flex-col">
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
          aria-label={
            sort === "recent"
              ? "Sorted by recent use; sort by name"
              : "Sorted by name; sort by recent use"
          }
          className="h-7 shrink-0 rounded px-1.5 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
          onClick={() => setSort(sort === "recent" ? "name" : "recent")}
        >
          {sort === "recent" ? "Recent" : "Name"}
        </button>
      </div>
      <div
        role="tree"
        aria-label="Workspaces"
        className={`min-h-0 flex-1 overflow-y-auto px-1.5 pb-2 ${UNDER_PANEL_PAD}`}
      >
        {model.noMatch ? (
          <EmptyNote
            title={`No workspace matches “${query.trim()}”`}
            body="Search looks at names and linked stories; agent:‹name› and kind:story, named or scratch narrow it."
          />
        ) : (
          <>
            <SectionHead label="Open" count={model.open.length}>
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
            {model.open.map((row) => (
              <WorkspaceRow key={row.id} {...rowProps(row)} />
            ))}
            {(model.groups.length > 0 || model.saved.length > 0) && (
              <SectionHead
                label="Saved"
                count={model.saved.length + model.groups.reduce((n, g) => n + g.rows.length, 0)}
              />
            )}
            {model.groups.map((group) => (
              <div key={group.id} role="group" aria-label={group.name}>
                <GroupHead
                  teamKey={teamKey}
                  id={group.id}
                  name={group.name}
                  n={group.index < 9 ? group.index + 1 : null}
                />
                {group.rows.map((row) => (
                  <WorkspaceRow key={row.id} {...rowProps(row)} inGroup />
                ))}
              </div>
            ))}
            {model.saved.map((row) => (
              <WorkspaceRow key={row.id} {...rowProps(row)} />
            ))}
            {model.savedTotal === 0 && !searching && (
              <EmptyNote
                title="No saved workspaces yet"
                body="Press + to make one, or ask the Foreman to build one."
              />
            )}
            {loose.length > 0 && !searching && (
              <NoWorkspaceRow teamKey={teamKey} agents={loose} waiting={waiting} />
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
        description="The layout is forgotten. Its agents keep their chats under their roles, and no files are touched."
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

/** A group's header, by its name and its ⌃⌘ key: a click shows the group's tiles. */
function GroupHead({
  teamKey,
  id,
  name,
  n,
}: {
  teamKey: string;
  id: string;
  name: string;
  n: number | null;
}) {
  const key = useGroupKeyText(n);
  return (
    <button
      type="button"
      data-workspace-group={id}
      className="flex h-6 w-full items-center gap-1.5 rounded px-1 text-xs text-muted-foreground hover:bg-accent/40 hover:text-foreground"
      onClick={() => void switchToGroup(teamKey, id)}
    >
      <Layers size={12} aria-hidden />
      <span className="truncate font-medium">{name}</span>
      {key && <kbd className="ml-auto font-sans tabular-nums">{key}</kbd>}
    </button>
  );
}

/** An icon-only book pill in the story's stage colour, the story id on hover. */
function StoryBadge({
  teamKey,
  storyId,
  path,
}: {
  teamKey: string;
  storyId: string;
  path?: string;
}) {
  const stage = useStatusState(useTreeStoryStatus(teamKey, path));
  return (
    <span
      role="img"
      aria-label={`Linked to ${storyId}`}
      title={`Linked to ${storyId}`}
      data-story-badge={storyId}
      className="inline-flex shrink-0 items-center rounded-full bg-muted px-1 py-0.5"
      style={stage?.color ? { color: stage.color } : undefined}
    >
      <BookOpen size={10} aria-hidden />
    </span>
  );
}

interface WorkspaceRowProps {
  teamKey: string;
  row: WorkspaceListRow;
  current: boolean;
  agents: readonly AgentSessionRow[];
  waiting: ReadonlySet<string>;
  onDelete: (row: WorkspaceListRow) => void;
  inGroup?: boolean;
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
  inGroup = false,
}: WorkspaceRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const needs = agents.some((a) => !!a.sessionId && waiting.has(a.sessionId));
  const unsaved = row.named && !row.saved;
  const name = [
    row.name,
    row.open ? "open" : "saved, not open",
    unsaved && "unsaved",
    needs && "needs you",
  ]
    .filter(Boolean)
    .join(", ");
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "F2" && row.named) {
      event.preventDefault();
      setRenaming(true);
    } else if (event.key === "ArrowRight" && agents.length > 0) {
      setExpanded(true);
    } else if (event.key === "ArrowLeft") {
      setExpanded(false);
    }
  };
  return (
    <div role="treeitem" aria-expanded={agents.length > 0 ? expanded : undefined} aria-label={name}>
      <div
        data-workspace-row={row.id}
        data-state={unsaved ? "unsaved" : row.open ? "open" : "saved"}
        className={cn(ROW, inGroup && "pl-4", current && "cs-workspace-card-selected")}
      >
        <button
          type="button"
          tabIndex={-1}
          aria-label={expanded ? `Hide ${row.name}'s agents` : `Show ${row.name}'s agents`}
          disabled={agents.length === 0}
          className="grid size-4 shrink-0 place-items-center rounded text-muted-foreground disabled:invisible"
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight
            size={12}
            aria-hidden
            className={cn("transition-transform", expanded && "rotate-90")}
          />
        </button>
        <i
          aria-hidden
          data-dot={row.open ? "open" : "closed"}
          className={cn(
            "size-2 shrink-0 rounded-full",
            row.open ? "bg-primary" : "border border-muted-foreground",
          )}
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
            aria-current={current ? "page" : undefined}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
            onClick={() => openRow(teamKey, row)}
            onKeyDown={onKeyDown}
          >
            <span className="truncate">{row.name}</span>
            {row.storyId && (
              <StoryBadge teamKey={teamKey} storyId={row.storyId} path={row.storyFilePath} />
            )}
          </button>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1 text-xs">
          {needs && <StatusMark mark="question" size="sm" />}
          {unsaved && (
            <>
              <span className="text-warning-ink group-hover/ws:hidden">Unsaved</span>
              <button
                type="button"
                className="hidden rounded px-1 text-warning-ink hover:bg-accent/40 group-hover/ws:inline"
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
          {!row.open && !row.madeBy && agents.length === 0 && row.lastOpenedAtMs > 0 && (
            <span className="text-muted-foreground group-hover/ws:hidden">
              {whenText(row.lastOpenedAtMs)}
            </span>
          )}
          <RowMenu
            teamKey={teamKey}
            row={row}
            onRename={() => setRenaming(true)}
            onDelete={onDelete}
          />
        </span>
      </div>
      {expanded &&
        agents.map((agent) => (
          <AgentRow key={agent.handle} teamKey={teamKey} row={agent} waiting={waiting} />
        ))}
    </div>
  );
});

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
  onRename,
  onDelete,
}: {
  teamKey: string;
  row: WorkspaceListRow;
  onRename: () => void;
  onDelete: (row: WorkspaceListRow) => void;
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

/** One running agent under its workspace, as the agents dock says it: face, name, status word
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
      className={cn(ROW, "pl-8")}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
    >
      <button
        type="button"
        role="treeitem"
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

/** Agents running outside any workspace, as one row of their own. */
function NoWorkspaceRow({
  teamKey,
  agents,
  waiting,
}: {
  teamKey: string;
  agents: readonly AgentSessionRow[];
  waiting: ReadonlySet<string>;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div role="treeitem" aria-expanded={expanded} aria-label="No workspace" className="mt-1">
      <button
        type="button"
        data-workspace-row="none"
        className={cn(ROW, "w-full text-left text-muted-foreground")}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRight
          size={12}
          aria-hidden
          className={cn("shrink-0 transition-transform", expanded && "rotate-90")}
        />
        <span className="truncate">No workspace</span>
        <span className="ml-auto text-xs tabular-nums">{agents.length}</span>
      </button>
      {expanded &&
        agents.map((agent) => (
          <AgentRow key={agent.handle} teamKey={teamKey} row={agent} waiting={waiting} />
        ))}
    </div>
  );
}
