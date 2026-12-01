// SPDX-License-Identifier: MIT
/**
 * What an agent tile's activity row does: "Open its CLI" on an ask the CLI alone can answer, and
 * Restart on a crashed agent. Each is one call on the tile's own agent.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { relaunchAgentInLiveShell } from "@/shared/lib/agent-session-launcher";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { selectSessionHome, useViewerStore } from "@/shared/stores/viewer-store";

import { chooseAgentTileView } from "../stores/agent-tile-view";
import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { restartTab } from "./terminal-close";
import { runRestart } from "./terminal-restart";

/** "Open its CLI": the tile shows its agent's CLI, with the keyboard in it. */
export function openAgentCli(tileKey: string): void {
  // The ask card's own stories replace this body with their action; the row's call stays.
  const sessionId = runningSessionOfAgentKey(tileKey, useInboxSessionsStore.getState().sessions);
  if (sessionId) chooseAgentTileView(tileKey, sessionId, "cli", "focus");
}

/**
 * Restart a crashed agent: launched in a shell that still runs, the agent's launch line goes in
 * again; a tab whose process ended starts a new one, as its menu's Restart does. One at a time
 * per session, shared with the pane's ended bar.
 */
export function restartCrashedAgent(sessionId: string): void {
  const { exitBySession, launchBySession } = useAgentStateStore.getState();
  const launch = launchBySession[sessionId];
  if (!exitBySession[sessionId] && launch && !launch.exec) {
    runRestart(sessionId, "Relaunch", () => relaunchAgentInLiveShell(sessionId, launch.line));
    return;
  }
  const home = selectSessionHome(useViewerStore.getState(), sessionId);
  if (home) restartTab(home.teamKey, home.workspaceId, sessionId);
}
