// SPDX-License-Identifier: MIT
/**
 * A request to open the Agents app with New agent ready, from anywhere (the nav's Agents header).
 * The Agents app's list column takes the request when it shows, and opens its New agent dialog.
 */
import { create } from "zustand";

import { openAgents } from "@/features/agents/agents-virtual-tab";

export const useNewAgentRequest = create<{ pending: boolean }>(() => ({ pending: false }));

/** Opens the Agents app with its New agent dialog open. */
export function openNewAgent(): void {
  useNewAgentRequest.setState({ pending: true });
  openAgents();
}

/** Takes a pending request: true once per request. */
export function takeNewAgentRequest(): boolean {
  if (!useNewAgentRequest.getState().pending) return false;
  useNewAgentRequest.setState({ pending: false });
  return true;
}
