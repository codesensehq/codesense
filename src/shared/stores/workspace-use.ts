// SPDX-License-Identifier: MIT
/**
 * When each workspace was last used, for the Workspaces list's Recent order. A named workspace
 * keeps its stamp in its record (`touchNamedWorkspace`); a story or scratch workspace has none,
 * so its stamp lives here, in memory.
 */
import { create } from "zustand";

import { touchNamedWorkspace } from "@/shared/stores/named-workspaces";

/** A tile focus stamps its workspace at most this often. */
export const FOCUS_STAMP_MS = 30_000;

interface WorkspaceUseState {
  /** The stamps of workspaces that have no named record. */
  usedAt: Readonly<Record<string, number>>;
}

export const useWorkspaceUse = create<WorkspaceUseState>(() => ({ usedAt: {} }));

const lastStamp = new Map<string, number>();

/** Stamps a landing on workspace `id`. With `throttleMs`, a stamp newer than that is kept. */
export function markWorkspaceUsed(id: string, opts: { throttleMs?: number; now?: number } = {}) {
  const t = opts.now ?? Date.now();
  const before = lastStamp.get(id);
  if (opts.throttleMs !== undefined && before !== undefined && t - before < opts.throttleMs) return;
  lastStamp.set(id, t);
  if (touchNamedWorkspace(id)) return;
  useWorkspaceUse.setState((s) => ({ usedAt: { ...s.usedAt, [id]: t } }));
}

/** Forgets every stamp, so a test starts clean. */
export function resetWorkspaceUseForTests(): void {
  lastStamp.clear();
  useWorkspaceUse.setState({ usedAt: {} });
}
