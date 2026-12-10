// SPDX-License-Identifier: MIT
/**
 * The spans each scope's tile groups have made (⌃⌘+arrow), newest last, so the opposite arrow
 * gives the last one back exactly. A step keeps the tree before and after it; it gives back only
 * while the scope's tree is still the one it left, so any other change (a drag, a move, a divider,
 * an undo) makes the whole stack stale, and the next read drops it. Kept per scope in local
 * storage, as group names are, so a reload keeps it.
 */
import { create } from "zustand";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { TileDirection } from "@/shared/tiling/tile-keys";

const STORAGE_KEY = "codesense.tile-span-stack";

/** One span: the group, the way it went, and the trees before and after it. */
export interface SpanStep {
  cell: string;
  way: TileDirection;
  before: MosaicNode;
  after: MosaicNode;
}

type StepsByScope = Readonly<Record<string, readonly SpanStep[]>>;

function load(): StepsByScope {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as StepsByScope) : {};
  } catch {
    return {};
  }
}

function save(byScope: StepsByScope): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(byScope));
  } catch {
    // The stack stays for this run.
  }
}

interface TileSpanStackState {
  byScope: StepsByScope;
  /** Sets `scopeId`'s steps; an empty list drops its entry. */
  set(scopeId: string, steps: readonly SpanStep[]): void;
}

export const useTileSpanStack = create<TileSpanStackState>((set) => ({
  byScope: load(),
  set: (scopeId, steps) =>
    set((s) => {
      const byScope = { ...s.byScope };
      if (steps.length === 0) delete byScope[scopeId];
      else byScope[scopeId] = steps;
      save(byScope);
      return { byScope };
    }),
}));

const OPPOSITE: Record<TileDirection, TileDirection> = {
  left: "right",
  right: "left",
  up: "down",
  down: "up",
};

/** Two trees alike, sizes to float noise. */
function sameTree(a: MosaicNode | null, b: MosaicNode): boolean {
  if (a === null || a.kind !== b.kind) return false;
  if (a.kind === "leaf") return a.id === (b as typeof a).id;
  const s = b as typeof a;
  return (
    a.axis === s.axis &&
    a.children.length === s.children.length &&
    a.sizes.every((size, i) => Math.abs(size - (s.sizes[i] ?? NaN)) < 1e-6) &&
    a.children.every((child, i) => sameTree(child, s.children[i]))
  );
}

/** `scopeId`'s steps while its tree is still the last one's after; none, dropping them, once it
 *  isn't. */
export function spanStepsOf(scopeId: string, tree: MosaicNode | null): readonly SpanStep[] {
  const steps = useTileSpanStack.getState().byScope[scopeId] ?? [];
  const last = steps.at(-1);
  if (!last) return [];
  if (sameTree(tree, last.after)) return steps;
  useTileSpanStack.getState().set(scopeId, []);
  return [];
}

/** The step the arrow `way` on group `cell` gives back: the last one, when it is `cell`'s and
 *  went the opposite way. */
export function giveBackOf(
  scopeId: string,
  tree: MosaicNode | null,
  cell: string,
  way: TileDirection,
): SpanStep | null {
  const last = spanStepsOf(scopeId, tree).at(-1);
  return last && last.cell === cell && last.way === OPPOSITE[way] ? last : null;
}

/** Adds `step` to `scopeId`'s stack, over the steps still in force. */
export function pushSpanStep(scopeId: string, step: SpanStep): void {
  const steps = spanStepsOf(scopeId, step.before);
  useTileSpanStack.getState().set(scopeId, [...steps, step]);
}

/** Drops `scopeId`'s last step, once given back. */
export function popSpanStep(scopeId: string): void {
  const steps = useTileSpanStack.getState().byScope[scopeId] ?? [];
  useTileSpanStack.getState().set(scopeId, steps.slice(0, -1));
}

/** Tests: an empty stack in every scope. */
export function resetTileSpanStackForTests(): void {
  useTileSpanStack.setState({ byScope: {} });
}
