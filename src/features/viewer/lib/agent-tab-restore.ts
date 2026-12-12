// SPDX-License-Identifier: MIT
/**
 * Agent tabs back after a restart. Once the tile layouts are restored and the session list is
 * read, each agent tile a cell holds whose agent ended relaunches under its own launch, with
 * the args its launch's record keeps for resuming the CLI's conversation
 * (`dashboard_agent_tab_resumes`). It comes back with the same handle, so the same name, inbox
 * thread and tile, and moves into the tile that holds its key. A tab whose launch kept no
 * conversation it can resume is left saying it ended, with Resume.
 *
 * At most `RESTORE_CONCURRENCY` relaunch at once, and nothing waits on them: first paint never
 * does. It runs once per app start, in the main window.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { cellHoldingTab, cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore, whenTileLayoutsRestored } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import {
  dashboardAgentTabResumes,
  type AgentTabResume,
  type SessionListRow,
} from "@/tauri/commands";

import { handleOfAgentKey } from "./session-of-agent-key";

/** How many agents relaunch at once. */
export const RESTORE_CONCURRENCY = 3;

/** An agent tile to bring back: the tile's key, its team, and its ended session's row. */
export interface RestoreTarget {
  teamKey: string;
  key: string;
  row: SessionListRow;
}

export interface RestoreDeps {
  /** The tile layouts are restored. */
  layoutsRestored: () => Promise<void>;
  /** The session list, once read. */
  sessions: () => Promise<readonly SessionListRow[]>;
  /** The agent keys each team's cells hold. */
  agentKeys: () => { teamKey: string; key: string }[];
  resumes: (handles: string[]) => Promise<AgentTabResume[]>;
  /** Relaunches `target` with `resume`, giving the new session. */
  relaunch: (target: RestoreTarget, resume: AgentTabResume) => Promise<{ sessionId: string }>;
  /** Moves `sessionId` into the tile holding `target`'s key. */
  place: (target: RestoreTarget, sessionId: string) => void;
}

/** The agent tiles to bring back: each one whose agent the list has ended, once per handle. */
export function restoreTargets(
  keys: readonly { teamKey: string; key: string }[],
  rows: readonly SessionListRow[],
): RestoreTarget[] {
  const seen = new Set<string>();
  const targets: RestoreTarget[] = [];
  for (const { teamKey, key } of keys) {
    const handle = handleOfAgentKey(key);
    const row = handle ? rows.find((r) => r.handle === handle) : undefined;
    if (!row || row.state !== "exited" || seen.has(row.handle)) continue;
    seen.add(row.handle);
    targets.push({ teamKey, key, row });
  }
  return targets;
}

/** Runs `tasks` with at most `limit` at once. */
async function runLimited(tasks: (() => Promise<void>)[], limit: number): Promise<void> {
  const queue = [...tasks];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) await task();
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
}

/** Brings back every agent tile whose launch kept a conversation to resume. */
export async function restoreAgentTabs(deps: RestoreDeps = realDeps): Promise<void> {
  await deps.layoutsRestored();
  const rows = await deps.sessions();
  const targets = restoreTargets(deps.agentKeys(), rows);
  if (targets.length === 0) return;
  const resumes = new Map(
    (await deps.resumes(targets.map((t) => t.row.handle))).map((r) => [r.handle, r]),
  );
  await runLimited(
    targets.map((target) => async () => {
      const resume = resumes.get(target.row.handle);
      if (!resume) return;
      try {
        const { sessionId } = await deps.relaunch(target, resume);
        deps.place(target, sessionId);
      } catch (error) {
        logger.warn("viewer", `restoring ${target.row.handle} failed: ${String(error)}`);
      }
    }),
    RESTORE_CONCURRENCY,
  );
}

let started = false;

/** Starts the restore once per app start, in the main window, without waiting on it. */
export function startAgentTabRestore(): void {
  if (started || !isMainWindow()) return;
  started = true;
  void restoreAgentTabs().catch((error: unknown) =>
    logger.warn("viewer", `agent tab restore failed: ${String(error)}`),
  );
}

const realDeps: RestoreDeps = {
  layoutsRestored: () => whenTileLayoutsRestored(),
  sessions: () =>
    new Promise((resolve) => {
      const read = useInboxSessionsStore.getState().sessions;
      if (read) return resolve(read);
      const stop = useInboxSessionsStore.subscribe((s) => {
        if (!s.sessions) return;
        stop();
        resolve(s.sessions);
      });
    }),
  agentKeys: () => {
    const byTeam = useTileCellTabs.getState().byTeam;
    return Object.keys(byTeam).flatMap((teamKey) =>
      [...cellsOfTeam(byTeam, teamKey).values()].flatMap((tabs) =>
        tabs.keys.filter((key) => tileKindOf(key) === "agent").map((key) => ({ teamKey, key })),
      ),
    );
  },
  resumes: (handles) => dashboardAgentTabResumes(handles),
  relaunch: async ({ teamKey, row }, resume) => {
    if (!row.agent) throw new Error("its saved agent is unknown");
    const cwd = resume.cwd;
    if (!cwd) throw new Error("its folder is unknown");
    // Loaded here, so this module stays off the saved-agent launcher's import graph.
    const { relaunchAgentUnderHandle } =
      await import("@/features/dashboard/components/dashboard-launch-controller");
    return relaunchAgentUnderHandle({
      teamKey,
      workspaceKey: row.workspace ?? useViewerStore.getState().activeWorkspace[teamKey] ?? teamKey,
      handle: row.handle,
      agent: row.agent,
      cwd,
      title: row.displayName,
      resumeArgs: resume.resumeArgs,
    });
  },
  place: ({ teamKey, key }, sessionId) => {
    const cell = cellHoldingTab(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey), key);
    if (cell) useViewerStore.getState().moveTerminalTabToTile(teamKey, sessionId, cell, key);
  },
};
