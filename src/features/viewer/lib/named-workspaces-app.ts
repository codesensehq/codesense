// SPDX-License-Identifier: MIT
/**
 * Named workspaces in the window: the slice (`named-workspaces`) holds the records, this opens
 * them as `named` workspaces in the viewer store and keeps their agents current.
 *
 * - New workspace opens an "Untitled ‹n›" workspace at the team's folder and focuses it; so does
 *   opening a file with no workspace open, the file its first tab.
 * - A workspace's agents follow its tabs: a tab opened in it is launched there (Delete stops
 *   it); one that closes leaves the record. Every workspace is saved when it is made and
 *   autosaves each change.
 * - Close keeps the workspace and every agent running (the tabs stay as a closed-but-running
 *   shadow). Delete is the only removal; it ends only the tabs launched there.
 * - Reopening a workspace after a restart relaunches its agents, each resuming its CLI's
 *   conversation with the args its launch's record names (`dashboardAgentTabResumes`), kept on
 *   the workspace while the tab runs; one whose CLI can't resume starts fresh in the same folder.
 * - The file, dashboard and room tabs joined to its tile are saved with it and come back when
 *   it reopens; Delete drops them (`named-workspace-tabs.ts`).
 *
 * Everything here waits for the tiles flag: with it off nothing reads or writes the file.
 */
import { placeInArea } from "@/features/shell/lib/right-area";
import { subscribeLegacyGroups } from "@/features/workspaces-nav/lib/legacy-groups";
import { folderToLink } from "@/features/workspaces-nav/lib/workspace-folder";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import {
  areaOfWorkspace,
  sendWorkspaceToArea,
  slotAreas,
  workspaceScopeOf,
} from "@/features/shell/slots/slot-areas";
import { connectAgentSession, makeRealLaunchDeps } from "@/shared/lib/agent-session-launcher";
import { CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM } from "@/shared/lib/codesense-docs";
import {
  FOREMAN_AGENT_KEY,
  FOREMAN_WORKSPACE_ID,
  isForemanWorkspaceId,
} from "@/shared/lib/foreman-workspace";
import { logger } from "@/shared/lib/logger";
import { dashboardAgentTabResumes } from "@/tauri/commands";
import { resolveTeamContentContext } from "@/shared/lib/team-content-context";
import {
  buildTeamKey,
  getActiveTeamKey,
  parseTeamKey,
  teamKeyHasTeam,
} from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { FOCUS_STAMP_MS, markWorkspaceUsed } from "@/shared/stores/workspace-use";
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  deleteNamedWorkspace,
  duplicateNamedWorkspace,
  ensureForemanWorkspace,
  FOREMAN_WORKSPACE_NAME,
  linkNamedWorkspaceFolders,
  loadNamedWorkspaces,
  namedWorkspaceById,
  namedWorkspaceRows,
  namedWorkspaceNameTaken,
  openNamedWorkspace,
  renameNamedWorkspace,
  setDeletedAgentsStopper,
  setDeletedTabsDropper,
  setNamedWorkspaceAgents,
  setNamedWorkspacesPersistence,
  type NamedWorkspaceAgent,
  type NamedWorkspaceCreator,
} from "@/shared/stores/named-workspaces";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  selectRunningTerminalTabIndex,
  setMainOpenRedirect,
  useViewerStore,
  whenTileLayoutsRestored,
  type TerminalTab,
} from "@/shared/stores/viewer-store";
import { tauriNamedWorkspaces } from "@/tauri/named-workspaces";

import { useAgentListProjectionStore } from "./agent-list-projection";
import { activateAndFocus, focusActiveWorkspaceTerminal } from "./focus-cascade";
import { dropJoinedTabs, followJoinedTabs, restoreJoinedTabs } from "./named-workspace-tabs";
import { migrateLayouts } from "./layout-migration";
import { subscribeSavedLayouts } from "./saved-layouts";
import { rememberAgentLaunch } from "./agent-launch-retry";
import { openInMain } from "./main-open-redirect";
import { setUntitledOpener } from "./tile-key-actions";
import {
  migrateAllWorkspaceGroups,
  removeFromTree,
} from "@/features/workspaces-nav/lib/workspace-placement";

/** The `agentKey` a plain terminal tab records. */
export const TERMINAL_AGENT = "terminal";

const viewer = () => useViewerStore.getState();

/** The team's folder, the cwd a new workspace starts in; "" before the team is known. */
function teamFolder(teamKey: string): string {
  const orgs = useOrgStore.getState();
  const content = resolveTeamContentContext(teamKey, orgs.orgs, orgs.discoveryComplete);
  return content.kind === "ready" ? content.source.teamContentPath : "";
}

/** Shows named workspace `id` in the viewer, restoring its running tabs if it was closed.
 *  With `spawn: false` a workspace with no tab gets no shell of its own. */
function showInViewer(
  teamKey: string,
  id: string,
  cwd: string,
  focus: boolean,
  spawn?: boolean,
): void {
  viewer().openWorkspace({
    teamKey,
    workspaceId: id,
    kind: "named",
    cwd,
    restoreSoftClosed: true,
    focus,
    ...(spawn === false ? { spawn } : {}),
  });
}

/**
 * Shows `teamKey`'s open workspace `id` in the window's primary area, whatever its id: one another
 * area shows moves to it (`sendWorkspaceToArea`), so it is never drawn twice. Nothing when it isn't
 * open, or before the primary area registers. Whether it shows there now.
 */
export function showInPrimaryArea(teamKey: string, id: string): boolean {
  const primary = slotAreas().find((a) => a.primary);
  const key = workspaceScopeOf(teamKey, id);
  return !!primary && !!key && sendWorkspaceToArea(key, primary.id);
}

/**
 * Opens saved workspace `id` without taking the foreground (`focus: false`), then shows it in
 * area `area`, as the area's picker does. Its agents come back as any reopen's do. When it can't,
 * nothing is bound and it rejects with the reason, in words for the picker's toast.
 */
export async function openSavedInArea(teamKey: string, id: string, area: string): Promise<void> {
  if (!namedWorkspaceById(id)) throw new Error("it is no longer saved.");
  await openSavedNamedWorkspace(teamKey, id, { focus: false });
  const key = workspaceScopeOf(teamKey, id);
  if (!key) throw new Error("it didn't open in this window.");
  if (!sendWorkspaceToArea(key, area)) throw new Error("it closed before it could show here.");
}

/**
 * Opens a new workspace, saved at once. A person's takes focus; an agent's appears in the strip and
 * never takes focus. Returns its id, or null with tiles off.
 */
export async function newNamedWorkspace(
  teamKey: string,
  opts: { name?: string; cwd?: string; createdBy?: NamedWorkspaceCreator } = {},
): Promise<string | null> {
  if (!(await tilesEnabled())) return null;
  const cwd = opts.cwd ?? teamFolder(teamKey);
  const createdBy = opts.createdBy ?? "person";
  const id = createNamedWorkspace({
    ...(opts.name ? { name: opts.name } : {}),
    ...(cwd ? { cwd } : {}),
    createdBy,
  });
  showInViewer(teamKey, id, cwd, createdBy === "person");
  // A person's open asks for the focus, as a pill's press does: the tile's own mount-time focus
  // yields to a control that holds it, such as the + that was pressed.
  if (createdBy === "person") activateAndFocus({ teamKey, workspaceId: id });
  return id;
}

/** Opens a new "Untitled ‹n›" for a person's open with no workspace open, focused and with no
 *  shell of its own: what they opened is its first tab. */
function openUntitledForOpen(teamKey: string): void {
  const cwd = teamFolder(teamKey);
  const id = createNamedWorkspace({ ...(cwd ? { cwd } : {}), createdBy: "person" });
  showInViewer(teamKey, id, cwd, true, false);
}

/** Whether `workspaceId` names a named workspace. */
function isNamedWorkspaceId(workspaceId: string | null | undefined): workspaceId is string {
  return !!workspaceId && workspaceId.startsWith("ws:");
}

/** The team's active workspace when it is a named one, so a launch from the window joins it. */
export function activeNamedWorkspace(teamKey: string): string | undefined {
  const id = viewer().activeWorkspace[teamKey];
  return isNamedWorkspaceId(id) && namedWorkspaceById(id) ? id : undefined;
}

/** Whether `sessionId` still runs: a tab runs it anywhere in the window, or the roster lists it
 *  running with no tab here (out of sight, waiting to be shown). */
function sessionRuns(sessionId: string | undefined): boolean {
  if (!sessionId) return false;
  const index = selectRunningTerminalTabIndex(viewer());
  const tabbed = Object.values(index).some((byWs) =>
    Object.values(byWs).some((tabs) => tabs.some((t) => t.sessionId === sessionId)),
  );
  if (tabbed) return true;
  const roster = useAgentListProjectionStore.getState().sessions ?? [];
  return roster.some((r) => r.sessionId === sessionId && r.alive);
}

/** How many tabs run in named workspace `id`: its running tabs in any team, and agents it
 *  records that run with no tab here. What an agent's delete of it asks first about. */
export function runningInNamedWorkspace(id: string): number {
  const index = selectRunningTerminalTabIndex(viewer());
  const tabs = Object.values(index).flatMap((byWs) => byWs[id] ?? []);
  const tabbed = new Set(tabs.map((t) => t.sessionId));
  const untabbed = (namedWorkspaceById(id)?.agents ?? []).filter(
    (a) => a.sessionId && !tabbed.has(a.sessionId) && sessionRuns(a.sessionId),
  );
  return tabs.length + untabbed.length;
}

/** The statuses of an agent at work: stopping it loses work in flight. */
const WORKING_STATUSES: ReadonlySet<string> = new Set(["running", "thinking", "tool-running"]);

/** The sessions named workspace `id` holds: its tabs in any team, and the agents it records that
 *  run with no tab here. */
function namedWorkspaceSessions(id: string): string[] {
  const index = selectRunningTerminalTabIndex(viewer());
  const tabbed = Object.values(index).flatMap((byWs) => (byWs[id] ?? []).map((t) => t.sessionId));
  const seen = new Set(tabbed);
  const untabbed = (namedWorkspaceById(id)?.agents ?? []).flatMap((a) =>
    a.sessionId && !seen.has(a.sessionId) && sessionRuns(a.sessionId) ? [a.sessionId] : [],
  );
  return [...tabbed, ...untabbed];
}

/** The agents working now in named workspace `id`, by name: what closing it would interrupt. */
export function workingInNamedWorkspace(id: string): string[] {
  const roster = useAgentListProjectionStore.getState().sessions ?? [];
  const byId = new Map(roster.map((r) => [r.sessionId, r]));
  return namedWorkspaceSessions(id).flatMap((sessionId) => {
    const row = byId.get(sessionId);
    return row?.effectiveStatus && WORKING_STATUSES.has(row.effectiveStatus)
      ? [row.displayName ?? row.handle]
      : [];
  });
}

/**
 * Closes named workspace `id` as a deliberate stop, as the Workspaces list's Close does: its
 * record stays listed, closed, and every terminal and agent in it ends, whether it is open, or
 * closed with its terminals kept running out of sight. Its layout and nesting are kept. The
 * Foreman workspace is refused (`closeNamedWorkspace` throws).
 */
export function stopNamedWorkspace(id: string): void {
  const untabbed = (namedWorkspaceById(id)?.agents ?? []).filter(
    (a) => a.sessionId && sessionRuns(a.sessionId),
  );
  closeNamedWorkspace(id);
  const v = viewer();
  for (const teamKey of Object.keys(v.workspaces))
    if (v.workspaces[teamKey]?.some((w) => w.id === id))
      viewer().closeWorkspace(teamKey, id, { killTerminals: true, endRemote: true });
  for (const teamKey of Object.keys(v.softClosedWorkspaces))
    if (viewer().softClosedWorkspaces[teamKey]?.[id])
      viewer().killTerminalsForSoftClosedWorkspace(teamKey, id, { endRemote: true });
  // Agents it records that run with no tab here end by their session.
  stopDeleted(untabbed.filter((a) => a.sessionId && sessionRuns(a.sessionId)));
}

/**
 * Opens saved workspace `id` and focuses it: the person's open from the Workspaces list puts the
 * keyboard in its terminal (`keyboard`, on by default), as a pill's does, so they type without a
 * second click; an agent's show (`keyboard: false`) never takes it. With `focus: false` it opens
 * without taking the foreground or the keyboard, for an area to show. Its running tabs come back as
 * they were; after a restart its agents relaunch into it, Claude resuming its conversation.
 */
export async function openSavedNamedWorkspace(
  teamKey: string,
  id: string,
  opts: { spawn?: boolean; keyboard?: boolean; focus?: boolean } = {},
): Promise<void> {
  if (!(await tilesEnabled())) return;
  const row = namedWorkspaceById(id);
  if (!row) return;
  const agents = openNamedWorkspace(id);
  const focus = opts.focus !== false;
  showInViewer(teamKey, id, row.cwd ?? teamFolder(teamKey), focus, opts.spawn);
  if (focus && opts.keyboard !== false) focusActiveWorkspaceTerminal(teamKey);
  restoreJoinedTabs(teamKey, id, row.tabs);
  await relaunchStopped(teamKey, id, agents);
}

/** Relaunches each of workspace `id`'s agents that no longer runs; a plain terminal stays. */
function relaunchStopped(
  teamKey: string,
  id: string,
  agents: readonly NamedWorkspaceAgent[],
): Promise<unknown> {
  return Promise.all(
    agents.map((agent, i) =>
      agent.agentKey === TERMINAL_AGENT || sessionRuns(agent.sessionId)
        ? Promise.resolve()
        : relaunch(teamKey, id, agent, i),
    ),
  );
}

/**
 * Shows named workspace `id` and focuses it, to bring an agent's tab into it: a closed one
 * opens as Open does, an open one comes to the front. Neither gets a shell of its own, as the
 * agent's tab is on its way. False with tiles off or when there is no such workspace.
 */
export async function showNamedWorkspace(teamKey: string, id: string): Promise<boolean> {
  if (!(await tilesEnabled())) return false;
  const row = namedWorkspaceById(id);
  if (!row) return false;
  if (!row.open) await openSavedNamedWorkspace(teamKey, id, { spawn: false, keyboard: false });
  else showInViewer(teamKey, id, row.cwd ?? teamFolder(teamKey), true, false);
  return true;
}

/** Whether `agentKey` names a saved agent rather than a CLI: `<org>/<team>/<id>`, the org one
 *  that is connected (its slug may hold a `/`), the team and id one plain segment each. */
export function isSavedAgentKey(agentKey: string | undefined): agentKey is string {
  if (!agentKey) return false;
  return useOrgStore
    .getState()
    .orgs.some(
      (o) =>
        agentKey.startsWith(`${o.slug}/`) &&
        /^[^/\s]+\/[^/\s]+$/.test(agentKey.slice(o.slug.length + 1)),
    );
}

/** In flight relaunches, by workspace and slot, so a second show doesn't start a second copy. */
const relaunching = new Set<string>();

async function relaunch(
  teamKey: string,
  id: string,
  agent: NamedWorkspaceAgent,
  i: number,
): Promise<void> {
  const role = `${id}#${i}`;
  const args = agent.resumeArgs;
  const resume = args?.length ? { resumeArgs: () => args } : {};
  const name = agent.name ?? agent.agentKey;
  const title = agent.name ? { title: agent.name } : {};
  // A saved agent launches as itself, prepared by the backend; a CLI on the PATH by the name it
  // was launched as. Either in the folder it ran in.
  const start = async (): Promise<{ sessionId: string }> => {
    if (!isSavedAgentKey(agent.agentKey)) {
      return connectAgentSession(
        {
          teamKey,
          orgRoot: agent.cwd,
          agentPath: agent.agentKey,
          role,
          workspaceKey: id,
          ...title,
          ...resume,
        },
        makeRealLaunchDeps(async () => {}),
      );
    }
    // Loaded here, so this module stays off the saved-agent launcher's import graph.
    const { connectNamedAgent } =
      await import("@/features/dashboard/components/dashboard-launch-controller");
    return connectNamedAgent(
      { teamKey, cwd: agent.cwd, role, workspaceKey: id, ...title, ...resume },
      { agent: agent.agentKey },
    );
  };
  const launch = async () => {
    const session = await start();
    claimSession(id, agent, session.sessionId);
  };
  // A launch that fails says why on the workspace's setup line, whose Retry runs it again.
  const run = () =>
    launch().catch((error: unknown) => {
      logger.warn("viewer", `reopening ${id}: ${agent.agentKey} did not start: ${String(error)}`);
      viewer().failAgentRun(
        teamKey,
        id,
        name,
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    });
  if (relaunching.has(role)) return;
  relaunching.add(role);
  rememberAgentLaunch(teamKey, id, [name], run);
  await run()
    .catch(() => {})
    .finally(() => relaunching.delete(role));
}

/** Points `agent`'s record at the session that now runs it. Its tab can arrive first, and the
 *  entry the tab sync made for it then folds into this one, which keeps the saved agent key. */
function claimSession(id: string, agent: NamedWorkspaceAgent, sessionId: string): void {
  const row = namedWorkspaceById(id);
  if (!row) return;
  seen.add(sessionId);
  setNamedWorkspaceAgents(
    id,
    row.agents
      .filter((a) => a === agent || a.sessionId !== sessionId)
      .map((a) => (a === agent ? { ...a, sessionId } : a)),
  );
}

/**
 * Closes named workspace `id` from the strip or a menu, with no question: it stays listed and
 * its agents keep running.
 */
export async function closeNamedWorkspaceTile(teamKey: string, id: string): Promise<void> {
  if (!(await tilesEnabled())) return;
  if (!namedWorkspaceById(id)) {
    viewer().requestCloseWorkspace(teamKey, id);
    return;
  }
  closeNamedWorkspace(id);
  // Close keeps the tabs running in the viewer's shadow.
  viewer().requestCloseWorkspace(teamKey, id);
}

/** What is wrong with `name` for workspace `id` (empty, or another's), or null. */
export function workspaceNameProblem(name: string, id: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Type a name, or press Esc to cancel.";
  if (namedWorkspaceNameTaken(trimmed, id)) return `A workspace called ${trimmed} already exists`;
  return null;
}

/** Renames workspace `id`; returns the problem, or null. */
export async function nameNamedWorkspace(id: string, name: string): Promise<string | null> {
  if (!(await tilesEnabled())) return null;
  const problem = workspaceNameProblem(name, id);
  if (problem) return problem;
  try {
    await renameNamedWorkspace(id, name);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Opens a copy of workspace `id` beside it ("‹name› copy") and focuses it. Its
 *  agents are listed in the copy and start when it is reopened; its joined tabs come
 *  along, save one another tile already shows, which stays put. */
export async function duplicateNamedWorkspaceTile(teamKey: string, id: string): Promise<void> {
  // A copy of the Foreman workspace would run a second Foreman.
  if (isForemanWorkspaceId(id)) return;
  if (!(await tilesEnabled())) return;
  const copy = duplicateNamedWorkspace(id);
  const row = namedWorkspaceById(copy);
  showInViewer(teamKey, copy, row?.cwd ?? teamFolder(teamKey), true);
  restoreJoinedTabs(teamKey, copy, row?.tabs);
}

/** Deletes named workspace `id`, the only way one goes: an open one closes first, and the agents
 *  launched into it stop (ones it adopted keep running). */
export async function deleteNamedWorkspaceTile(teamKey: string, id: string): Promise<void> {
  if (isForemanWorkspaceId(id)) return;
  if (!(await tilesEnabled())) return;
  if (namedWorkspaceById(id)?.open) viewer().requestCloseWorkspace(teamKey, id);
  await deleteNamedWorkspace(id);
  // Its child workspaces move up to its parent's place; none is deleted with it.
  removeFromTree(teamKey, id);
}

/** What a Delete stops, as words: "stops Pip and 1 terminal", or that it stops nothing. */
export function deleteStopsText(agents: readonly NamedWorkspaceAgent[]): string {
  const named = agents
    .filter((a) => a.agentKey !== TERMINAL_AGENT)
    .map((a) => a.name ?? a.agentKey);
  const terminals = agents.length - named.length;
  const parts = [
    ...named,
    ...(terminals > 0 ? [`${terminals} terminal${terminals === 1 ? "" : "s"}`] : []),
  ];
  if (parts.length === 0) return "Agents opened here keep running.";
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `Delete stops ${list}.`;
}

/** Ends the tabs a Delete stops. */
function stopDeleted(agents: NamedWorkspaceAgent[]): void {
  for (const agent of agents) {
    if (!agent.sessionId) continue;
    void viewer()
      .removeTerminalTabBySession(agent.sessionId, { kill: true })
      .catch((e: unknown) => logger.warn("viewer", `delete: ${String(e)}`));
  }
}

/** Sessions seen in a named workspace this run: one that leaves every tab has closed. */
const seen = new Set<string>();

/** Forgets that `sessionId` left a named workspace, so a record made for it now waits for its
 *  tab to come in rather than reading as closed. */
export function expectAgentTab(sessionId: string): void {
  seen.delete(sessionId);
}

/** The conversation each running tab's resume args were last read for: the one its hook names
 *  (`null` for a CLI that posts none), so they are read again only when it changes. */
const resumeReadFor = new Map<string, string | null>();

/** Reads the args that resume `sessionId`'s conversation (a named workspace's tab runs under its
 *  own session id) when its conversation changed or none are kept yet, and keeps them on the
 *  agent of workspace `id`. */
function refreshResumeArgs(id: string, sessionId: string, kept: string[] | undefined): void {
  const conversation = useAgentStateStore.getState().askBySession[sessionId]?.cliSession ?? null;
  if (resumeReadFor.has(sessionId) && resumeReadFor.get(sessionId) === conversation && kept) return;
  resumeReadFor.set(sessionId, conversation);
  void dashboardAgentTabResumes([sessionId])
    .then(([answer]) => {
      const args = answer?.resumeArgs;
      if (!args || args.join("\0") === kept?.join("\0")) return;
      const row = namedWorkspaceById(id);
      if (!row) return;
      setNamedWorkspaceAgents(
        id,
        row.agents.map((a) => (a.sessionId === sessionId ? { ...a, resumeArgs: args } : a)),
      );
    })
    .catch(() => resumeReadFor.delete(sessionId));
}

/** The record for `tab`, keeping what its earlier record knew (its resume args, adoption). The
 *  agent is the one CodeSense launched in the tab. */
function agentFor(tab: TerminalTab, cwd: string, prior?: NamedWorkspaceAgent): NamedWorkspaceAgent {
  const agents = useAgentStateStore.getState();
  const launched = agents.launchBySession[tab.sessionId]?.agent;
  // A saved agent keeps its key: its launch records only the CLI it runs.
  const agentKey = isSavedAgentKey(prior?.agentKey) ? prior.agentKey : launched;
  return {
    agentKey: agentKey ?? prior?.agentKey ?? TERMINAL_AGENT,
    cwd: tab.cwd ?? prior?.cwd ?? cwd,
    name: tab.name,
    sessionId: tab.sessionId,
    ...(prior?.handle ? { handle: prior.handle } : {}),
    ...(prior?.resumeArgs ? { resumeArgs: prior.resumeArgs } : {}),
    ...(prior?.tileKey ? { tileKey: prior.tileKey } : {}),
    launchedHere: prior ? prior.launchedHere : true,
  };
}

/** Brings each open named workspace's agents in line with its running tabs. */
function syncAgents(): void {
  const index = selectRunningTerminalTabIndex(viewer());
  for (const row of namedWorkspaceRows()) {
    if (!row.open) continue;
    const tabs = Object.values(index).flatMap((byWs) => byWs[row.id] ?? []);
    const bySession = new Map(row.agents.flatMap((a) => (a.sessionId ? [[a.sessionId, a]] : [])));
    const live = new Set(tabs.map((t) => t.sessionId));
    for (const sid of live) seen.add(sid);
    // A record whose session ran here this run and has gone closed with its tab; one still
    // waiting to relaunch (never seen) stays, and so does the Foreman in its own workspace,
    // which the next show relaunches into its conversation.
    const kept = row.agents.filter(
      (a) =>
        !a.sessionId ||
        live.has(a.sessionId) ||
        !seen.has(a.sessionId) ||
        isForemanOwnAgent(row.id, a),
    );
    const next = kept.map((a) => {
      const tab = a.sessionId ? tabs.find((t) => t.sessionId === a.sessionId) : undefined;
      return tab ? agentFor(tab, row.cwd ?? "", a) : a;
    });
    for (const tab of tabs) {
      if (!bySession.has(tab.sessionId)) next.push(agentFor(tab, row.cwd ?? ""));
    }
    setNamedWorkspaceAgents(row.id, next);
    for (const a of next) {
      if (a.sessionId && live.has(a.sessionId))
        refreshResumeArgs(row.id, a.sessionId, a.resumeArgs);
    }
  }
}

/** Whether `agent` is the Foreman running in its own workspace `id`. */
function isForemanOwnAgent(id: string, agent: NamedWorkspaceAgent): boolean {
  return isForemanWorkspaceId(id) && agent.agentKey === FOREMAN_AGENT_KEY;
}

let booted: Promise<void> | null = null;
/** The Foreman's agent once its workspace's record exists; null when the load failed. */
let foremanEnsured: Promise<NamedWorkspaceAgent> | null = null;

/** The CodeSense docs repo's root, once it is connected (at once when it already is). */
function whenDocsConnected(): Promise<string> {
  const docsRoot = () =>
    useOrgStore.getState().orgs.find((o) => o.slug === CODESENSE_DOCS_SLUG)?.org_root;
  const now = docsRoot();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const stop = useOrgStore.subscribe(() => {
      const root = docsRoot();
      if (!root) return;
      stop();
      resolve(root);
    });
  });
}

/** Settles once the viewer's saved layout is back and its tile layouts are read from their
 *  files, or there was none, or it failed. A save before then would be dropped
 *  (`layout-store-client.ts`), so a landing or a migration waits for this. */
async function whenLayoutRestored(): Promise<void> {
  if (!viewer().persistedStateRestored) {
    await new Promise<void>((resolve) => {
      const stop = useViewerStore.subscribe((s) => {
        if (!s.persistedStateRestored) return;
        stop();
        resolve();
      });
    });
  }
  await whenTileLayoutsRestored();
}

/**
 * The one team saved workspace `id` shows in, made the active team: the team it is already in,
 * else the active one, else the docs repo's own. It never opens a second copy in another team.
 */
function homeTeamKey(id: string): string {
  const orgs = useOrgStore.getState().orgs;
  const known = (team: string) => {
    const { orgSlug, teamName } = parseTeamKey(team);
    return orgs.some((o) => o.slug === orgSlug && o.teams.some((t) => t.name === teamName));
  };
  const holding = Object.entries(viewer().workspaces).find(
    ([team, list]) => list.some((w) => w.id === id) && known(team),
  )?.[0];
  const active = getActiveTeamKey();
  const team =
    holding ??
    (teamKeyHasTeam(active) ? active : buildTeamKey(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM));
  const { orgSlug, teamName } = parseTeamKey(team);
  if (team !== active && teamName) useOrgStore.getState().setActiveTeamIn(orgSlug, teamName);
  return team;
}

/** What showing the Foreman workspace came to: shown, or the reason it wasn't. */
export type ForemanShow = { shown: true } | { shown: false; reason: string };

/**
 * Settles true once the saved workspaces are read, the viewer's saved layout is back and the
 * workspaces every install has exist (once the docs repo is connected); false with tiles off or
 * when the saved workspaces couldn't be read.
 */
export async function whenSavedWorkspacesReady(): Promise<boolean> {
  if (!(await tilesEnabled())) return false;
  await bootNamedWorkspaces();
  await whenLayoutRestored();
  if (!foremanEnsured) return false;
  await foremanEnsured;
  return true;
}

/**
 * Opens saved workspace `id` in its team (`homeTeamKey`) without making it the active workspace,
 * starting its agents as any open does, for a place other than the foreground to show it. Its
 * team, or null when it has no saved record.
 */
export async function openSavedWorkspaceAside(id: string): Promise<string | null> {
  if (!namedWorkspaceById(id)) return null;
  const teamKey = homeTeamKey(id);
  await openSavedNamedWorkspace(teamKey, id, { spawn: false, keyboard: false, focus: false });
  return teamKey;
}

/**
 * Shows the Foreman workspace, focused, starting or resuming its agent as any saved workspace
 * does; an open one whose Foreman has stopped (its tab closed, its CLI exited) gets it back. An
 * area other than the primary one that shows it keeps it, and takes focus (activating a bound
 * workspace focuses its area); otherwise it shows in the window's primary area (main with its
 * slot on, else the bottom), or in `area` when one is asked for. Not shown with tiles off, or
 * when it doesn't exist (its saved workspaces could not be read).
 */
export async function showForemanWorkspace(area?: string): Promise<ForemanShow> {
  if (!(await tilesEnabled())) return { shown: false, reason: "tiles are off" };
  await bootNamedWorkspaces();
  if (!foremanEnsured) return { shown: false, reason: "the saved workspaces couldn't be read" };
  const agent = await foremanEnsured;
  await ensureForemanWorkspace(agent);
  const teamKey = homeTeamKey(FOREMAN_WORKSPACE_ID);
  const wasOpen = namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.open ?? false;
  // Not shown anywhere and asked into `area`: it opens aside and is placed there, as a pick from
  // the area's picker places it, rather than taking the foreground first.
  const shownNow =
    areaOfWorkspace(teamKey, FOREMAN_WORKSPACE_ID) !== null ||
    viewer().activeWorkspace?.[teamKey] === FOREMAN_WORKSPACE_ID;
  if (area && !shownNow && namedWorkspaceById(FOREMAN_WORKSPACE_ID)) {
    await openSavedWorkspaceAside(FOREMAN_WORKSPACE_ID);
    if (placeInArea(area, teamKey, FOREMAN_WORKSPACE_ID)) {
      const row = namedWorkspaceById(FOREMAN_WORKSPACE_ID);
      if (wasOpen && row) await relaunchStopped(teamKey, FOREMAN_WORKSPACE_ID, row.agents);
      return { shown: true };
    }
  }
  if (!(await showNamedWorkspace(teamKey, FOREMAN_WORKSPACE_ID))) {
    return { shown: false, reason: "it has no saved record" };
  }
  if (!areaOfWorkspace(teamKey, FOREMAN_WORKSPACE_ID)) {
    showInPrimaryArea(teamKey, FOREMAN_WORKSPACE_ID);
  }
  const row = namedWorkspaceById(FOREMAN_WORKSPACE_ID);
  if (wasOpen && row) await relaunchStopped(teamKey, FOREMAN_WORKSPACE_ID, row.agents);
  return { shown: true };
}

let landed = false;

/** `dev:mock` only: `?foremanLanding=off`, or `localStorage["mock.foremanLanding"] = "off"`,
 *  starts where a start did before the Foreman workspace, for e2e specs about something else.
 *  The workspace is still made. Never true outside mock builds. */
function mockSkipsForemanLanding(): boolean {
  return (
    import.meta.env.MODE === "mock" &&
    (new URLSearchParams(window.location.search).get("foremanLanding") === "off" ||
      window.localStorage.getItem("mock.foremanLanding") === "off")
  );
}

/**
 * Where an app start lands, once per start: the Foreman workspace, shown once the saved
 * workspaces are read and the viewer's saved layout is back. A later call (an org refresh, a
 * repo attached) does nothing. False with tiles off, or when it couldn't be shown, so the start
 * lands where it did before.
 */
export async function landOnForeman(): Promise<boolean> {
  if (!(await tilesEnabled()) || mockSkipsForemanLanding()) return false;
  if (landed) return true;
  landed = true;
  await whenLayoutRestored();
  const show = await showForemanWorkspace();
  if (!show.shown) logger.warn("viewer", `landing on the Foreman workspace: ${show.reason}`);
  return show.shown;
}

/** Test seam: forget the boot and the landing, so a test boots afresh. */
export function resetNamedWorkspacesBootForTests(): void {
  booted = null;
  foremanEnsured = null;
  landed = false;
}

/** Nests every team's old workspace groups; a failure is logged, and the next load runs again. */
function migrateOldGroups(): void {
  migrateAllWorkspaceGroups().catch((error) =>
    logger.warn("viewer", `nesting old workspace groups: ${String(error)}`),
  );
}

/** Links each workspace saved before folder links existed to the folder it already mirrors
 *  (`folderToLink`): once, since a link, or an unlink, is kept and never redone. */
export function linkMirroredFolders(): void {
  const teamRoots = useOrgStore
    .getState()
    .orgs.flatMap((o) =>
      o.org_root ? o.teams.map((t) => pathToTeamContentDirSync(o.org_root, t.name)) : [],
    );
  linkNamedWorkspaceFolders(
    namedWorkspaceRows().flatMap((n) => {
      const folder = folderToLink(n, teamRoots);
      return folder ? [[n.id, folder] as [string, string]] : [];
    }),
  );
}

/** Installs the file backend and the Delete stopper, reads the saved workspaces and starts
 *  following tabs. Once per window; nothing with tiles off. */
export function bootNamedWorkspaces(): Promise<void> {
  booted ??= (async () => {
    if (!(await tilesEnabled())) return;
    setNamedWorkspacesPersistence(tauriNamedWorkspaces);
    setDeletedAgentsStopper(stopDeleted);
    setDeletedTabsDropper(dropJoinedTabs);
    setUntitledOpener(openUntitledForOpen);
    setMainOpenRedirect(openInMain);
    try {
      await loadNamedWorkspaces();
      // The saved tile layouts become named workspaces, over the records just read: once the
      // saved layout is back, and again when the saved state hands layouts over.
      subscribeSavedLayouts(() => void migrateLayouts());
      void whenLayoutRestored().then(migrateLayouts);
      // The old workspace groups become parent workspaces, for every team, whether or not its
      // Workspaces list is ever shown: they are read for this launch only, and the next save
      // drops them.
      subscribeLegacyGroups(migrateOldGroups);
      void whenLayoutRestored().then(migrateOldGroups);
      // The workspaces saved before folder links existed link to the folders they mirror, once
      // the team roots are known.
      linkMirroredFolders();
      useOrgStore.subscribe((s, prev) => {
        if (s.orgs !== prev.orgs) linkMirroredFolders();
      });
      // Only over a load that worked: a write now could replace a record it failed to read.
      foremanEnsured = whenDocsConnected().then(async (docsRoot) => {
        const agent: NamedWorkspaceAgent = {
          agentKey: FOREMAN_AGENT_KEY,
          cwd: docsRoot,
          name: FOREMAN_WORKSPACE_NAME,
          launchedHere: true,
        };
        await ensureForemanWorkspace(agent);
        return agent;
      });
    } catch (error) {
      logger.warn("viewer", `reading saved workspaces: ${String(error)}`);
    }
    followJoinedTabs();
    useViewerStore.subscribe((s, prev) => {
      if (selectRunningTerminalTabIndex(s) !== selectRunningTerminalTabIndex(prev)) syncAgents();
      // Every landing, by a strip click, a key, a row click or an agent, changes the active one.
      if (s.activeWorkspace !== prev.activeWorkspace) {
        for (const [team, id] of Object.entries(s.activeWorkspace)) {
          if (id && id !== prev.activeWorkspace[team]) markWorkspaceUsed(id);
        }
      }
    });
    // Focusing a tile of the active workspace keeps it recent, at most once in 30 s.
    useTileFocus.subscribe((s, prev) => {
      if (s.byTeam === prev.byTeam) return;
      const active = useViewerStore.getState().activeWorkspace;
      for (const team of Object.keys(s.byTeam)) {
        const id = active[team];
        if (id && s.byTeam[team]?.focused !== prev.byTeam[team]?.focused)
          markWorkspaceUsed(id, { throttleMs: FOCUS_STAMP_MS });
      }
    });
    // An agent's CLI session is named by its hooks after its tab opens.
    useAgentStateStore.subscribe((s, prev) => {
      if (s.askBySession !== prev.askBySession || s.launchBySession !== prev.launchBySession)
        syncAgents();
    });
  })();
  return booted;
}
