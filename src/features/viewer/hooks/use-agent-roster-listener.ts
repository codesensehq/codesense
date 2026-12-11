// SPDX-License-Identifier: MIT
import { useAgentListFactsMirror } from "./use-agent-list-facts";
import { useStaleArrowFilterCleanup } from "./use-stale-arrow-filter";
import { useAttendedAgentRelease } from "./use-attended-agent-release";
import { useEffect } from "react";
import { watchAgentListInputs } from "../lib/agent-list-inputs";
import { watchAgentList } from "../lib/agent-list-projection";

/** Keep the shared owner projections warm for native agent surfaces. Subscribes to no store. */
export function useAgentRosterListener(): void {
  useEffect(watchAgentListInputs, []);
  useEffect(watchAgentList, []);
}

/**
 * What follows the roster as it changes: the HTML list's facts, the saved arrow filter's
 * cleanup once nothing can bring its workspace back, and the release of a watched agent's
 * background-limit slot. A leaf that renders nothing, so a roster change (every few tens of
 * milliseconds while agents stream) re-renders this, never App.
 */
export function AgentRosterMirror(): null {
  useAgentListFactsMirror();
  useStaleArrowFilterCleanup();
  useAttendedAgentRelease();
  return null;
}
