// SPDX-License-Identifier: MIT
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useDashboardStreamStore } from "@/shared/stores/dashboard-stream-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { liveHub, type HubRow } from "@/features/dashboard/lib/live-hub";
import { countRows } from "@/features/inbox/projection";
import { logger } from "@/shared/lib/logger";
import { workspaceDisplayLabel } from "@/shared/lib/worktree/resolve";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { agentListRefresh, type AgentSessionRow, type SpendCapView } from "@/tauri/commands";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { AgentTreeNode, AgentWorkspaceRef } from "./agent-list-view";
import { sessionStoryOfWorkspace } from "./session-story";

export interface AgentListReference {
  id: string;
  sessionRef: string;
  inboxRef: string;
  teamKey: string;
  placementTeamRef?: string | null;
  parentId: string | null;
  parentSource: string | null;
  order: number;
  workspaceRef: string | null;
  storyRef: string | null;
  workspaceRank: number;
  crewParentId?: string | null;
  crewOrder?: number | null;
  crewLead?: boolean;
  statusGroup?: 0 | 1 | 2 | 3;
}
/** One live session's cost, from the topic's `sessionCost` rows: `costUsd` is null when a model it
 *  used has no rate, so the session shows no price rather than a wrong one. */
export interface SessionCostRow {
  costUsd: number | null;
  unpricedModels?: readonly string[];
}
type WorkspaceMap = Record<string, readonly Workspace[]>;
type ClosedMap = Record<string, Record<string, { workspace: Workspace }>>;
const EMPTY_NODES: AgentTreeNode[] = [];
const EMPTY_REFS: AgentListReference[] = [];

/** Decode parent and workspace references; all placement decisions came from Rust. */
export function joinAgentList(
  references: readonly AgentListReference[],
  sessions: readonly AgentSessionRow[],
  workspaces: WorkspaceMap,
  closed: ClosedMap,
): Map<string, AgentTreeNode[]> {
  const owners = new Map<string, AgentSessionRow>();
  for (const row of sessions) {
    owners.set(row.handle, row);
    if (row.sessionId) owners.set(row.sessionId, row);
    if (row.id) owners.set(row.id, row);
  }
  const nodes = new Map<string, AgentTreeNode>();
  const teams = new Map<string, AgentTreeNode[]>();
  const workspace = (team: string, id: string | null) =>
    id === null
      ? undefined
      : (workspaces[team]?.find((w) => w.id === id) ?? closed[team]?.[id]?.workspace);
  const ordered = [...references].sort((a, b) => a.order - b.order);
  for (const ref of ordered) {
    const row = owners.get(ref.sessionRef);
    if (!row) continue;
    const ws = workspace(ref.teamKey, ref.workspaceRef);
    const storyWs = workspace(ref.teamKey, ref.storyRef);
    const resolved: AgentWorkspaceRef | null = ws
      ? {
          id: ws.id,
          label: (ws.kind === "story" && ws.storyId) || ws.storyTitle || workspaceDisplayLabel(ws),
          kind: ws.kind === "story" ? "story" : "folder",
          storyStatus: ws.kind === "story" ? (ws.storyStatus ?? undefined) : undefined,
          storyTitle: ws.kind === "story" ? ws.storyTitle || undefined : undefined,
          sourceRepoSlug: ws.sourceRepoSlug,
          machineId:
            ws.location?.kind === "machine" && ws.location.machineId !== "local"
              ? ws.location.machineId
              : undefined,
        }
      : null;
    nodes.set(ref.id, {
      projectedId: ref.id,
      projectedParentId: ref.parentId,
      projectedOrder: ref.order,
      workspaceRank: ref.workspaceRank,
      crewLead: ref.crewLead,
      row,
      workspace: resolved,
      story: storyWs ? sessionStoryOfWorkspace(storyWs, ref.teamKey, storyWs.id) : null,
      children: [],
      teamKey: ref.teamKey,
      ...(ref.parentSource === "chosen" || ref.parentSource === "launcher"
        ? { parentSource: ref.parentSource }
        : {}),
    });
  }
  for (const ref of ordered) {
    const node = nodes.get(ref.id);
    if (!node) continue;
    const parent = ref.parentId ? nodes.get(ref.parentId) : undefined;
    if (parent) parent.children.push(node);
    else {
      const roots = teams.get(ref.teamKey) ?? [];
      roots.push(node);
      teams.set(ref.teamKey, roots);
    }
  }
  return teams;
}
export type SessionsUpdater =
  | AgentSessionRow[]
  | null
  | ((previous: AgentSessionRow[] | null) => AgentSessionRow[] | null);
export const useAgentListProjectionStore = create<{
  spend: Record<string, SpendCapView>;
  /** By session ref; empty until the backend publishes cost rows. */
  sessionCost: Record<string, SessionCostRow>;
  references: AgentListReference[];
  statusReferences: AgentListReference[];
  sessions: AgentSessionRow[] | null;
  /** Why the last read couldn't load the roster, or null; set only while no read is in flight. */
  error: string | null;
  partial: boolean;
  homeTeam: string | null;
  teamOrder: string[];
  reload: () => Promise<void>;
  setSessions: (next: SessionsUpdater) => void;
}>()((set) => ({
  spend: {},
  sessionCost: {},
  references: EMPTY_REFS,
  statusReferences: EMPTY_REFS,
  sessions: null,
  error: null,
  partial: true,
  homeTeam: null,
  teamOrder: [],
  // Reads again, by the same path every source change takes. A failed read left the roster not
  // whole (partial), so clearing its error shows the list loading until the read lands.
  reload: async () => {
    set({ error: null });
    try {
      await agentListRefresh();
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    }
  },
  setSessions: (next) =>
    set((state) => ({ sessions: typeof next === "function" ? next(state.sessions) : next })),
}));

// Headless output has no mounted terminal to feed the shared activity clock.
useAgentListProjectionStore.subscribe((state, previous) => {
  if (state.sessions === previous.sessions) return;
  const recordOutput = useAgentStateStore.getState().recordOutput;
  const previousBySession = new Map<string, AgentSessionRow>();
  for (const row of previous.sessions ?? []) {
    if (row.sessionId && !previousBySession.has(row.sessionId)) {
      previousBySession.set(row.sessionId, row);
    }
  }
  for (const row of state.sessions ?? []) {
    if (!row.sessionId) continue;
    if (row.lastOutputMs != null) recordOutput(row.sessionId, row.lastOutputMs);
    const previousOwner = previousBySession.get(row.sessionId);
    if (row.managedState && row.managedState !== previousOwner?.managedState) {
      const managed = useManagedSessionStore.getState();
      const changed = managed.states[row.sessionId] !== row.managedState;
      managed.receiveProjectedState(row.sessionId, row.managedState);
      if (row.managedState === "needs-attention" && changed)
        useDashboardStreamStore.getState().pushSessionDelta({
          origin: "session",
          kind: "session",
          sessionId: row.sessionId,
          status: "needs-attention",
        });
    }
  }
});

export function joinAgentOwners(
  sessions: readonly HubRow[],
  inbox: HubRow[],
  previous: readonly AgentSessionRow[] = [],
): AgentSessionRow[] {
  const counts = countRows(inbox);
  const before = new Map(previous.map((row) => [row.id ?? row.sessionId ?? row.handle, row]));
  return sessions.map((row) => {
    const team = row.team as { org: string; team: string } | null | undefined;
    const fields = counts.find(
      (count) => count.team.org === team?.org && count.team.team === team?.team,
    )?.sessions[String(row.handle)];
    const owned = Object.fromEntries(
      Object.entries(fields ?? {}).filter(([key]) => key !== "team"),
    );
    const joined = { ...row, ...owned } as unknown as AgentSessionRow;
    const old = before.get(joined.id ?? joined.sessionId ?? joined.handle);
    return old &&
      Object.keys(old).length === Object.keys(joined).length &&
      Object.entries(joined).every(([key, value]) => old[key as keyof AgentSessionRow] === value)
      ? old
      : joined;
  });
}

/** An early bridge action can read the same owners before the app-root watcher warms. */
export async function readAgentListSessions(): Promise<AgentSessionRow[]> {
  const cached = useAgentListProjectionStore.getState().sessions;
  if (cached !== null) return cached;
  const [sessions, inbox] = await Promise.all([
    liveHub.snapshot("sessions", "all"),
    liveHub.snapshot("inbox", "all"),
  ]);
  return joinAgentOwners(sessions.snapshot, inbox.snapshot);
}

/** Use the same placement team as the native agent list, including before its watcher warms. */
export async function readAgentListTeam(row: AgentSessionRow): Promise<string | null> {
  let references: readonly Pick<AgentListReference, "sessionRef" | "teamKey">[] =
    useAgentListProjectionStore.getState().references;
  const find = () =>
    references.find((ref) => [row.id, row.sessionId, row.handle].includes(ref.sessionRef));
  if (!find()) {
    const value = await liveHub.snapshot("agentList", "all");
    references = value.snapshot.filter(
      (ref) => typeof ref.sessionRef === "string" && ref.rowType !== "sessionCost",
    ) as unknown as AgentListReference[];
  }
  return find()?.teamKey ?? null;
}

type AgentListProjectionState = ReturnType<typeof useAgentListProjectionStore.getState>;

const sameList = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((item, at) => item === b[at]);
const sameRecord = <T>(
  a: Readonly<Record<string, T>>,
  b: Readonly<Record<string, T>>,
  same: (x: T, y: T) => boolean = Object.is,
) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k]!, b[k]!));
};

/**
 * The store's agent-list facts from a new `snapshot`, keeping each one that did not change as it
 * was: the hub keeps the rows a change did not touch, so an agent's new cost leaves its order,
 * references and spend as they were, and nothing that reads only those renders again.
 */
export function agentListUpdate(
  prev: Pick<
    AgentListProjectionState,
    "spend" | "sessionCost" | "homeTeam" | "teamOrder" | "references"
  >,
  snapshot: readonly HubRow[],
): Partial<AgentListProjectionState> {
  const stateRow = snapshot.find((row) => row.rowType === "state");
  const spend = Object.fromEntries(
    snapshot
      .filter((row) => row.rowType === "spend")
      .map((row) => [`${row.scopeKind}:${row.key}`, row.spend as unknown as SpendCapView]),
  );
  const sessionCost: Record<string, SessionCostRow> = Object.fromEntries(
    snapshot
      .filter((row) => row.rowType === "sessionCost" && typeof row.sessionRef === "string")
      .map((row) => [
        row.sessionRef as string,
        {
          costUsd: typeof row.costUsd === "number" ? row.costUsd : null,
          unpricedModels: row.unpricedModels as string[] | undefined,
        },
      ]),
  );
  const teamOrder = (stateRow?.teamOrder as string[]) ?? [];
  const references = snapshot.filter(
    (row) => typeof row.sessionRef === "string" && row.rowType !== "sessionCost",
  ) as unknown as AgentListReference[];
  return {
    spend: sameRecord(prev.spend, spend) ? prev.spend : spend,
    sessionCost: sameRecord(
      prev.sessionCost,
      sessionCost,
      (x, y) => x.costUsd === y.costUsd && x.unpricedModels === y.unpricedModels,
    )
      ? prev.sessionCost
      : sessionCost,
    homeTeam: (stateRow?.homeTeam as string) ?? null,
    teamOrder: sameList(prev.teamOrder, teamOrder) ? prev.teamOrder : teamOrder,
    references: sameList(prev.references, references) ? prev.references : references,
    partial: !stateRow?.ready,
    // Why the roster couldn't be read: the list says so, with a retry, instead of loading on.
    error: typeof stateRow?.rosterError === "string" ? stateRow.rosterError : null,
  };
}

let watchers = 0;
let stops: (() => void)[] = [];
let readyLogged = false;
const firstLogged = new Set<string>();

/** Logs `what` once per window, with its time since the page loaded: the stages between the
 *  engine's roster read and the list's first rows, so a slow first paint says which one waits. */
function logFirstOnce(what: string, detail = ""): void {
  if (firstLogged.has(what)) return;
  firstLogged.add(what);
  logger.info(
    "boot",
    `agents list ${what}: ${Math.round(performance.now())} ms after the window loaded${detail}`,
  );
}

/** The first agent-list snapshot with references: how many, the home team, and how many are its
 *  (the Live list draws the home team's alone). */
function logFirstReferences(state: { references: AgentListReference[]; homeTeam: string | null }) {
  if (state.references.length === 0) return;
  const home = state.references.filter((ref) => ref.teamKey === state.homeTeam).length;
  logFirstOnce(
    "first references",
    ` (${state.references.length}, ${home} in home team ${state.homeTeam ?? "none"})`,
  );
}

/** Logs, once per window, when the Agents list first has its whole roster: the boot timing the
 *  engine's log continues (`boot`, in ms since this window's page loaded). */
function logReadyOnce(partial: boolean): void {
  if (partial || readyLogged) return;
  readyLogged = true;
  logger.info(
    "boot",
    `agents list ready: ${Math.round(performance.now())} ms after the window loaded`,
  );
}
export function watchAgentList(): () => void {
  if (++watchers === 1) {
    let sessions: HubRow[] | null = null;
    let inbox: HubRow[] = [];
    const joinOwners = () => {
      if (!sessions) return;
      const previous = useAgentListProjectionStore.getState().sessions ?? [];
      const next = joinAgentOwners(sessions, inbox, previous);
      if (
        useAgentListProjectionStore.getState().sessions === null ||
        next.length !== previous.length ||
        next.some((row, index) => row !== previous[index])
      )
        useAgentListProjectionStore.setState({ sessions: next });
    };
    stops = [
      liveHub.watch("sessions", "all", (value) => {
        sessions = value.snapshot;
        logFirstOnce("first sessions", ` (${value.snapshot.length})`);
        joinOwners();
      }),
      liveHub.watch("inbox", "all", (value) => {
        inbox = value.snapshot;
        joinOwners();
      }),
      liveHub.watch("agentList", "all", (value) => {
        logReadyOnce(!value.snapshot.find((row) => row.rowType === "state")?.ready);
        useAgentListProjectionStore.setState((state) => agentListUpdate(state, value.snapshot));
        logFirstReferences(useAgentListProjectionStore.getState());
      }),
    ];
  }
  return () => {
    if (--watchers === 0) {
      for (const stop of stops) stop();
      stops = [];
    }
  };
}
export function useAgentListTrees(): Map<string, AgentTreeNode[]> {
  useEffect(watchAgentList, []);
  const references = useAgentListProjectionStore((s) => s.references);
  const sessions = useAgentListProjectionStore((s) => s.sessions);
  const workspaces = useViewerStore((s) => s.workspaces);
  const closed = useViewerStore((s) => s.softClosedWorkspaces);
  return useMemo(
    () => joinAgentList(references, sessions ?? [], workspaces, closed),
    [references, sessions, workspaces, closed],
  );
}
/** A team's running agents as the shared roster has them: a read of what is already projected,
 *  which starts no watcher or fetch of its own. Empty until `enabled`. */
export function useProjectedTeamAgents(teamKey: string, enabled: boolean): AgentSessionRow[] {
  const references = useAgentListProjectionStore((s) => s.references);
  const sessions = useAgentListProjectionStore((s) => s.sessions);
  return useMemo(
    () =>
      enabled
        ? (joinAgentList(references, sessions ?? [], {}, {}).get(teamKey) ?? EMPTY_NODES)
            .map((n) => n.row)
            .filter((r) => r.alive)
        : [],
    [enabled, references, sessions, teamKey],
  );
}
export function useAgentListNodes(teamKey: string): AgentTreeNode[] {
  return useAgentListTrees().get(teamKey) ?? EMPTY_NODES;
}

/** Decode the workspace crew edges separately from the pane's chosen-manager tree. */
export function projectedWorkspaceTree(
  teamKey: string,
  workspaceId: string,
  sources: Pick<ReturnType<typeof useViewerStore.getState>, "workspaces" | "softClosedWorkspaces">,
): AgentTreeNode[] {
  const state = useAgentListProjectionStore.getState();
  const references = state.references
    .filter(
      (ref) =>
        ref.teamKey === teamKey &&
        ref.workspaceRef === workspaceId &&
        typeof ref.crewOrder === "number",
    )
    .map((ref) => ({ ...ref, parentId: ref.crewParentId ?? null, order: ref.crewOrder ?? 0 }));
  return (
    joinAgentList(
      references,
      state.sessions ?? [],
      sources.workspaces,
      sources.softClosedWorkspaces,
    ).get(teamKey) ?? EMPTY_NODES
  );
}

/** Read the separate Rust order only while the Status arrangement is mounted. */
export function useAgentStatusOrder(enabled: boolean): readonly AgentListReference[] {
  useEffect(() => {
    if (!enabled) return;
    return liveHub.watch("agentList", "all|status", (value) =>
      useAgentListProjectionStore.setState((state) => {
        const next = value.snapshot.filter(
          (row) => typeof row.sessionRef === "string" && row.rowType !== "sessionCost",
        ) as unknown as AgentListReference[];
        return sameList(state.statusReferences, next) ? {} : { statusReferences: next };
      }),
    );
  }, [enabled]);
  return useAgentListProjectionStore((state) => state.statusReferences);
}

export function projectedStatusNodes(
  references: readonly AgentListReference[],
  nodes: readonly AgentTreeNode[],
) {
  const byId = new Map<string, AgentTreeNode>();
  const visit = (nodes: readonly AgentTreeNode[]) => {
    for (const node of nodes) {
      if (node.projectedId) byId.set(node.projectedId, node);
      visit(node.children);
    }
  };
  visit(nodes);
  return [...references]
    .sort((a, b) => a.order - b.order)
    .flatMap((ref) => {
      const node = byId.get(ref.id);
      return node
        ? [
            {
              node: { ...node, children: [] },
              teamKey: node.teamKey ?? ref.teamKey,
              rank: ref.statusGroup ?? 3,
            },
          ]
        : [];
    });
}

export function projectedSession(sessionId: string): AgentSessionRow | undefined {
  return useAgentListProjectionStore
    .getState()
    .sessions?.find((row) => row.sessionId === sessionId || row.id === sessionId);
}
