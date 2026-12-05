// SPDX-License-Identifier: MIT
/**
 * Which tab the nav's Agents section shows, Agent management or Live agents, and the way to open
 * Live from anywhere (the ended-agent toast, the reveal paths). Per window and not persisted: a
 * new window starts on Agent management.
 */
import { create } from "zustand";

import { useViewerStore } from "@/shared/stores/viewer-store";

import { showLeftNavView } from "./left-nav-view";

export type AgentsNavTab = "management" | "live";

export const useAgentsNavTabStore = create<{
  tab: AgentsNavTab;
  /** Live shows its run history instead of its list. */
  history: boolean;
  /** Bumped by each open request, so a repeat of the same request is seen. */
  nonce: number;
}>(() => ({ tab: "management", history: false, nonce: 0 }));

/** Open Agents ▸ Live agents: in its run history with `history`, narrowed to one agent with
 *  `agentKey` (the same chip the dock's reveal sets). Shows no bottom pane or dock. */
export function openLiveAgents(opts: { agentKey?: string; name?: string; history?: boolean } = {}) {
  const viewer = useViewerStore.getState();
  if (opts.agentKey) {
    useViewerStore.setState({
      agentsListFilter: { agentKey: opts.agentKey, name: opts.name ?? opts.agentKey },
    });
  } else if (viewer.agentsListFilter) viewer.clearAgentsListFilter();
  showLeftNavView("agents");
  useAgentsNavTabStore.setState((s) => ({
    tab: "live",
    history: opts.history === true,
    nonce: s.nonce + 1,
  }));
}

/** Open Agents ▸ Agent management. */
export function openAgentManagement(): void {
  showLeftNavView("agents");
  useAgentsNavTabStore.setState({ tab: "management", history: false });
}
