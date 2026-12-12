// SPDX-License-Identifier: MIT
/**
 * The nav's live agents list state (its run history or its list), and the way to open it from
 * anywhere (the ended-agent toast, the reveal paths). Per window and not persisted.
 */
import { create } from "zustand";

import { useViewerStore } from "@/shared/stores/viewer-store";

import { showLeftNavView } from "./left-nav-view";

export const useAgentsNavTabStore = create<{
  /** Live shows its run history instead of its list. */
  history: boolean;
  /** Bumped by each open request, so a repeat of the same request is seen. */
  nonce: number;
}>(() => ({ history: false, nonce: 0 }));

/** Open the nav's live agents list: in its run history with `history`, narrowed to one agent with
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
    history: opts.history === true,
    nonce: s.nonce + 1,
  }));
}
