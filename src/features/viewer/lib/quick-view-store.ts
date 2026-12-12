// SPDX-License-Identifier: MIT
/**
 * The quick look: one agent at a time, in its chat or CLI popup beside its row. Its host (the
 * Agents list, a dashboard row's menu) keeps the agent in its own state; the store only makes it
 * the one agent the quick look shows, so opening another agent anywhere closes the first. Files
 * have no quick look: a click opens them in their file viewer tile.
 */
import { useEffect, useRef } from "react";
import { create } from "zustand";

/** An agent, by its handle in its team. */
export interface QuickViewAgent {
  kind: "agent";
  teamKey: string;
  handle: string;
}

const useStore = create<{ target: QuickViewAgent | null }>(() => ({ target: null }));

const sameAgent = (a: QuickViewAgent, b: QuickViewAgent): boolean =>
  a.teamKey === b.teamKey && a.handle === b.handle;

export function closeQuickView(): void {
  useStore.setState({ target: null });
}

export function quickViewTarget(): QuickViewAgent | null {
  return useStore.getState().target;
}

/**
 * For a host that keeps the agent it shows in its own state (the Agents list, a dashboard row's
 * menu): while `agent` is set it is the one agent the quick look shows, and when anything else
 * replaces it (another host's agent, the store closing it) `onLost` runs so the host closes too.
 * Clearing `agent` clears the store's target if it is still this agent.
 */
export function useHostedPeek(agent: QuickViewAgent | null, onLost: () => void): void {
  const lostRef = useRef(onLost);
  useEffect(() => {
    lostRef.current = onLost;
  });
  const teamKey = agent?.teamKey ?? null;
  const handle = agent?.handle ?? null;
  useEffect(() => {
    if (teamKey === null || handle === null) return;
    const mine: QuickViewAgent = { kind: "agent", teamKey, handle };
    const shown = useStore.getState().target;
    if (!shown || !sameAgent(shown, mine)) useStore.setState({ target: mine });
    const unsubscribe = useStore.subscribe((state) => {
      if (!state.target || !sameAgent(state.target, mine)) lostRef.current();
    });
    return () => {
      unsubscribe();
      const now = useStore.getState().target;
      if (now && sameAgent(now, mine)) useStore.setState({ target: null });
    };
  }, [teamKey, handle]);
}
