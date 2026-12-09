// SPDX-License-Identifier: MIT
/**
 * The workspace header's breadcrumb for a nested workspace: `Checkout › Payments › Card form`,
 * ↑ to open the parent, and ▾ listing the siblings. A crumb opens its workspace the way the
 * Workspaces list's row does; the current one is a label. A top-level workspace with children
 * shows its own name as the only crumb, and ▾ lists its children. When the crumbs don't fit, the
 * middle ones fold into "…", a menu of them, and the current name truncates last.
 *
 * ▾'s items read the agents (for each sibling's mark) only while the menu is open.
 */
import { ArrowUp, ChevronDown } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { teamPlace, useWaitingSessions } from "@/features/viewer/hooks/use-waiting-set";
import { useAgentListNodes } from "@/features/viewer/lib/agent-list-projection";
import { openWorkspaceRow } from "@/features/workspaces-nav/lib/open-workspace-row";
import {
  agentsByWorkspace,
  buildWorkspaceList,
  openWorkspaceInput,
  whenText,
  type WorkspaceListRow,
} from "@/features/workspaces-nav/lib/workspace-list-model";
import { placeAgents, workspaceActivityOf } from "@/features/workspaces-nav/lib/workspace-marks";
import {
  childrenOf,
  parentOf,
  rollUp,
  type ParentMap,
} from "@/features/workspaces-nav/lib/workspace-parents";
import { useParentMap } from "@/features/workspaces-nav/lib/workspace-placement";
import { AgentActivityIcon } from "@/shared/components/agent-activity-icon";
import {
  AGENT_ACTIVITY,
  isQuietActivity,
  workspaceActivity,
  type AgentActivityState,
} from "@/shared/lib/agent-activity";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { useNamedWorkspaces } from "@/shared/stores/named-workspaces";
import { readTeamKeyed, useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

import { crumbsOf, foldCrumbs, siblingIds, type Crumb } from "../lib/workspace-header-model";

const NO_AGENTS: readonly AgentSessionRow[] = [];

/** What the breadcrumb reads about the workspaces of a team. */
export interface Breadcrumb {
  crumbs: Crumb[];
  rows: ReadonlyMap<string, WorkspaceListRow>;
  parents: ParentMap;
}

/** The breadcrumb of `workspaceId`, or null when it has none (a top-level workspace without
 *  children, which draws nothing). The list's rows are built only once something is nested. */
export function useBreadcrumb(teamKey: string | null, workspaceId: string | undefined) {
  const parents = useParentMap(teamKey ?? "");
  const named = useNamedWorkspaces();
  const workspaces = useTeamWorkspaces(teamKey ?? "");
  const placed =
    !!workspaceId &&
    (parentOf(parents, workspaceId) !== undefined || childrenOf(parents, workspaceId).length > 0);
  return useMemo<Breadcrumb | null>(() => {
    if (!placed || !workspaceId) return null;
    const list = buildWorkspaceList({
      named,
      openWorkspaces: workspaces.map(openWorkspaceInput),
      parents,
      query: "",
      sort: "name",
    });
    const rows = new Map(list.flat.map((row) => [row.id, row]));
    const crumbs = crumbsOf(
      parents,
      workspaceId,
      new Set(rows.keys()),
      (id) => rows.get(id)?.name ?? id,
    );
    return crumbs.length > 0 ? { crumbs, rows, parents } : null;
  }, [placed, workspaceId, named, workspaces, parents]);
}

/** The width ↑ and ▾ take, which the crumbs don't have. */
const CONTROLS_PX = 64;
/** Each crumb's padding and separator, for the width the full trail would need. */
const CRUMB_PX = 22;

const CRUMB_RING =
  "rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const BUTTON = `shrink-0 p-0.5 hover:bg-muted ${CRUMB_RING}`;

/**
 * `cap` is the share of the header the breadcrumb may take: all of it in a plain header, a part
 * in a story's, which has more to say. The trail folds when the full text would be wider.
 */
export function WorkspaceBreadcrumb({
  teamKey,
  workspaceId,
  breadcrumb,
  cap,
}: {
  teamKey: string;
  workspaceId: string;
  breadcrumb: Breadcrumb;
  cap: number;
}) {
  const { crumbs, rows, parents } = breadcrumb;
  const box = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(false);
  const fullWidth = crumbs.reduce((sum, c) => sum + c.name.length * 7 + CRUMB_PX, 0);
  useLayoutEffect(() => {
    const host = box.current?.parentElement;
    if (!host) return;
    const check = () => setFolded(fullWidth > host.clientWidth * cap - CONTROLS_PX);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(host);
    return () => observer.disconnect();
  }, [cap, fullWidth]);

  const open = (id: string) => {
    const row = rows.get(id);
    if (row) openWorkspaceRow(teamKey, row);
  };
  const parent = parentOf(parents, workspaceId);
  const { head, hidden, tail } = folded
    ? foldCrumbs(crumbs)
    : { head: crumbs.slice(0, -1), hidden: [], tail: crumbs.slice(-1) };
  const current = tail[0];

  return (
    <div
      ref={box}
      data-testid="workspace-breadcrumb"
      className="flex min-w-0 shrink items-center gap-0.5"
      style={{ flexShrink: 1_000 }}
    >
      <button
        type="button"
        aria-label="Open parent workspace"
        data-testid="workspace-breadcrumb-up"
        disabled={parent === undefined || !rows.has(parent)}
        className={`${BUTTON} rounded text-muted-foreground disabled:opacity-40 disabled:hover:bg-transparent`}
        onClick={() => parent !== undefined && open(parent)}
      >
        <ArrowUp className="size-3.5" />
      </button>
      <nav aria-label="Breadcrumb" className="min-w-0">
        <ol className="flex min-w-0 items-center gap-1 whitespace-nowrap">
          {head.map((crumb) => (
            <li
              key={crumb.id}
              className="flex min-w-0 items-center gap-1"
              style={{ flexShrink: 100 }}
            >
              <button
                type="button"
                data-testid="workspace-breadcrumb-crumb"
                data-crumb={crumb.id}
                title={crumb.name}
                className={`min-w-0 truncate px-0.5 text-muted-foreground hover:text-foreground ${CRUMB_RING}`}
                onClick={() => open(crumb.id)}
              >
                {crumb.name}
              </button>
              <Separator />
            </li>
          ))}
          {hidden.length > 0 && (
            <li className="flex shrink-0 items-center gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Show the workspaces between"
                    data-testid="workspace-breadcrumb-fold"
                    className={`px-0.5 text-muted-foreground hover:text-foreground ${CRUMB_RING}`}
                  >
                    …
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {hidden.map((crumb) => (
                    <DropdownMenuItem
                      key={crumb.id}
                      data-crumb={crumb.id}
                      onSelect={() => open(crumb.id)}
                    >
                      {crumb.name}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <Separator />
            </li>
          )}
          <li className="min-w-0" style={{ flexShrink: 1 }}>
            <span
              aria-current="page"
              data-testid="workspace-breadcrumb-current"
              title={current.name}
              className="block truncate px-0.5 font-medium"
            >
              {current.name}
            </span>
          </li>
        </ol>
      </nav>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Sibling workspaces"
            data-testid="workspace-breadcrumb-siblings"
            className={`${BUTTON} rounded text-muted-foreground`}
          >
            <ChevronDown className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" data-testid="workspace-breadcrumb-menu">
          <SiblingItems
            teamKey={teamKey}
            workspaceId={workspaceId}
            rows={rows}
            parents={parents}
            onOpen={open}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function Separator() {
  return (
    <span aria-hidden className="shrink-0 text-muted-foreground">
      ›
    </span>
  );
}

/** The word for a workspace's state: closed, or open with what its agents say (idle when quiet). */
function statusWord(row: WorkspaceListRow, state: AgentActivityState | undefined): string {
  if (!row.open) return "closed";
  return isQuietActivity(state) ? "idle" : AGENT_ACTIVITY[state!].label.toLowerCase();
}

/** The ▾ menu's rows: each sibling with its status, most urgent activity and last use, the workspace
 *  the person came from first and marked "back". Read only while the menu is open. */
function SiblingItems({
  teamKey,
  workspaceId,
  rows,
  parents,
  onOpen,
}: {
  teamKey: string;
  workspaceId: string;
  rows: ReadonlyMap<string, WorkspaceListRow>;
  parents: ParentMap;
  onOpen: (id: string) => void;
}) {
  const nodes = useAgentListNodes(teamKey);
  const waiting = useWaitingSessions(teamPlace(teamKey));
  const agents = useMemo(() => agentsByWorkspace(placeAgents(nodes)), [nodes]);
  // The workspace focus was on before this one: the store's recency, as flip-to-last reads it.
  const previous = useViewerStore(
    (s) => readTeamKeyed(s.mruWorkspaceStack, teamKey, []).find((id) => id !== workspaceId) ?? "",
  );
  const known = useMemo(() => new Set(rows.keys()), [rows]);
  const { ids, back } = siblingIds(parents, workspaceId, known, previous || undefined);
  const own = (id: string) => workspaceActivityOf(agents.get(id) ?? NO_AGENTS, waiting);
  if (ids.length === 0)
    return (
      <div
        className="px-2 py-1.5 text-xs text-muted-foreground"
        data-testid="workspace-breadcrumb-none"
      >
        No other workspaces here
      </div>
    );
  return (
    <>
      {ids.map((id) => {
        const row = rows.get(id)!;
        const state = workspaceActivity([
          own(id),
          rollUp(parents, id, own, (c) => known.has(c)).state,
        ]);
        return (
          <DropdownMenuItem
            key={id}
            data-sibling={id}
            data-back={id === back ? "" : undefined}
            className="gap-2"
            onSelect={() => onOpen(id)}
          >
            <span className="min-w-0 flex-1 truncate">{row.name}</span>
            {id === back && (
              <span className="shrink-0 rounded-full border border-border px-1.5 text-[10px]">
                back
              </span>
            )}
            {!isQuietActivity(state) && <AgentActivityIcon state={state!} size={8} decorative />}
            <span className="shrink-0 text-muted-foreground">{statusWord(row, state)}</span>
            {row.lastUsedAtMs > 0 && (
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {whenText(row.lastUsedAtMs)}
              </span>
            )}
          </DropdownMenuItem>
        );
      })}
    </>
  );
}
