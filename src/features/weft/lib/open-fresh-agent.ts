// SPDX-License-Identifier: MIT
import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";

/**
 * The empty CLI's "Start an agent": the dock's "Launch an agent" path, so both buttons do the
 * same thing. It opens the agent launch sheet for `teamKey` with no task, which picks the same
 * default agent and places it the same way, never a plain shell.
 */
export function startAgentInTeam(teamKey: string): void {
  openLaunchSheet({ teamKey, task: "" });
}
