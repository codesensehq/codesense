// SPDX-License-Identifier: MIT
/**
 * The spans each scope's tile groups have made (⌃⌘+arrow), newest last, so the opposite arrow
 * gives the last one back exactly. A step keeps the tree before and after it, and the groups it
 * covered with their tabs: a covered group is out of the tree, its tabs kept here, its terminals
 * held and its bodies kept mounted (`coveredTileKeys`). A step gives back while the scope's tree
 * is still the one it left, sizes aside: a divider moved since keeps it, any other change (a drag,
 * a move, an undo) makes the whole stack stale. A stale stack gives its covered groups back to
 * the tree (`releaseStaleSpans`), so none is lost. Kept per scope in local storage, as group names
 * are, so a reload keeps it.
 */
import { create } from "zustand";

import { sameMosaicStructure, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { CellTabs } from "@/shared/tiling/tile-host";
import { registerKeepPredicate } from "@/shared/tiling/tile-keep-alive";
import type { TileDirection } from "@/shared/tiling/tile-keys";

const STORAGE_KEY = "codesense.tile-span-stack";

/** A group a span covered, with the tabs it held. */
export interface CoveredGroup {
  cell: string;
  tabs: CellTabs;
}

/** One span: the group, the way it went, the trees before and after it, and what it covered. */
export interface SpanStep {
  cell: string;
  way: TileDirection;
  before: MosaicNode;
  after: MosaicNode;
  covered?: readonly CoveredGroup[];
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

/** `scopeId`'s steps while its tree is still the last one's after, sizes aside; none once it
 *  isn't. Reads only: `releaseStaleSpans` drops a stale stack. */
export function spanStepsOf(scopeId: string, tree: MosaicNode | null): readonly SpanStep[] {
  const steps = useTileSpanStack.getState().byScope[scopeId] ?? [];
  const last = steps.at(-1);
  return last && sameMosaicStructure(tree, last.after) ? steps : [];
}

/** Drops `scopeId`'s stack once `tree` is no longer the one its last step left, returning the
 *  groups it covered, which the caller puts back in the tree. Empty while the stack holds. */
export function releaseStaleSpans(scopeId: string, tree: MosaicNode | null): CoveredGroup[] {
  const steps = useTileSpanStack.getState().byScope[scopeId] ?? [];
  const last = steps.at(-1);
  if (!last || sameMosaicStructure(tree, last.after)) return [];
  useTileSpanStack.getState().set(scopeId, []);
  return steps.flatMap((step) => step.covered ?? []);
}

/** The groups `cell` of `scopeId` covers now, newest first, with the step that covered each. */
export function coveredBy(
  scopeId: string,
  tree: MosaicNode | null,
  cell: string,
): { group: CoveredGroup; step: number }[] {
  return spanStepsOf(scopeId, tree)
    .flatMap((step, i) =>
      step.cell === cell ? (step.covered ?? []).map((group) => ({ group, step: i })) : [],
    )
    .reverse();
}

/** Every tab key of every covered group, in every scope: they stay open, so nothing returns them
 *  to a tray or lets the keep-alive unload them. */
export function coveredTileKeys(): Set<string> {
  const keys = new Set<string>();
  for (const steps of Object.values(useTileSpanStack.getState().byScope))
    for (const step of steps)
      for (const group of step.covered ?? []) {
        for (const key of group.tabs.keys) keys.add(key);
      }
  return keys;
}

registerKeepPredicate((key) => coveredTileKeys().has(key));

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

/** Drops `scopeId`'s steps from `from` on, once given back: the last one by default. */
export function popSpanStep(scopeId: string, from?: number): void {
  const steps = useTileSpanStack.getState().byScope[scopeId] ?? [];
  useTileSpanStack.getState().set(scopeId, steps.slice(0, from ?? steps.length - 1));
}

/** Tests: an empty stack in every scope. */
export function resetTileSpanStackForTests(): void {
  useTileSpanStack.setState({ byScope: {} });
}
