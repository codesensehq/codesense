// SPDX-License-Identifier: MIT
/**
 * What an agent's `tile_open` left in this window: the tiles it added, marked on their tabs until
 * the person touches them (`tile-tab-frame.tsx`), and the one open held for a pin (`pinFirst`).
 * Kept by tile key and read per bar, so an open redraws the bars that hold the key and nothing
 * else. Nothing here moves focus.
 */
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

/** Where an agent's open landed (`landing.ts`). */
type AgentOpenLanding = "besideAgent" | "backgroundTab" | "pinned" | "agentTile" | "focusedTile";

interface AgentOpen {
  /** The agent's display name. */
  agent: string;
  landing: AgentOpenLanding;
}

/** An agent's open of a ref from another context repo, held until the person pins or declines. */
interface PinFirst {
  tileKey: string;
  /** The org of the repo the ref is from. */
  repo: string;
  agent: string;
}

interface AgentOpensState {
  opens: Readonly<Record<string, AgentOpen>>;
  pinFirst: PinFirst | null;
  mark(tileKey: string, open: AgentOpen): void;
  clear(tileKey: string): void;
  askPin(request: PinFirst): void;
  settlePin(): void;
}

export const useAgentOpensStore = create<AgentOpensState>((set) => ({
  opens: {},
  pinFirst: null,
  mark: (tileKey, open) => set((s) => ({ opens: { ...s.opens, [tileKey]: open } })),
  clear: (tileKey) =>
    set((s) => {
      if (!(tileKey in s.opens)) return s;
      const { [tileKey]: _gone, ...rest } = s.opens;
      return { opens: rest };
    }),
  askPin: (request) => set({ pinFirst: request }),
  settlePin: () => set({ pinFirst: null }),
}));

/** The person touched `tileKey`: its agent-added mark goes. A key with no mark costs nothing. */
export function clearAgentOpen(tileKey: string): void {
  useAgentOpensStore.getState().clear(tileKey);
}

/** The marks of `keys` (one bar's tabs), each an `AgentOpen` or null. A bar reads its own keys
 *  only, so a mark elsewhere does not redraw it. */
export function useAgentOpensOf(keys: readonly string[]): (AgentOpen | null)[] {
  return useAgentOpensStore(useShallow((s) => keys.map((key) => s.opens[key] ?? null)));
}

/** Drops every mark and the held pin, for tests. */
export function resetAgentOpensForTests(): void {
  useAgentOpensStore.setState({ opens: {}, pinFirst: null });
}
