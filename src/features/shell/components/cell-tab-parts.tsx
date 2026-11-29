// SPDX-License-Identifier: MIT
/**
 * The parts of a tile's tab bar each kind adds beyond its tab: a diff's worktree picker, ‹ › and
 * ⋯ items, and an HTML file's source. The window's cell tabs hand them to the bar by key.
 */
import type { ReactNode } from "react";

import { diffNavigatorOf } from "@/features/viewer/components/diff-tile-body";
import {
  diffKeyOfRow,
  DiffNavControls,
  DiffTabMenu,
  DiffWorktreePicker,
  HtmlSourceIdentity,
  useDiffWorktrees,
} from "@/features/viewer/components/tile-tab-faces";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

/** A diff's picker and ‹ ›. Picking a worktree shows its diff in this tab's place. */
function DiffTabControls({ tileKey, onPick }: { tileKey: string; onPick(key: string): void }) {
  const rows = useDiffWorktrees();
  const picked = rows.find((row) => diffKeyOfRow(row) === tileKey);
  return (
    <>
      <DiffWorktreePicker rows={rows} picked={picked} onPick={(row) => onPick(diffKeyOfRow(row))} />
      <DiffNavControls
        onPrev={() => diffNavigatorOf(tileKey)?.prev()}
        onNext={() => diffNavigatorOf(tileKey)?.next()}
      />
    </>
  );
}

function DiffTabMenuOf({ tileKey }: { tileKey: string }) {
  const rows = useDiffWorktrees();
  return <DiffTabMenu row={rows.find((row) => diffKeyOfRow(row) === tileKey)} />;
}

/** The active tab's controls; `replace` puts another key in its place. */
export function controlsOfTab(key: string, replace: (to: string) => void): ReactNode {
  return tileRefOfKey(key)?.kind === "diff" ? (
    <DiffTabControls tileKey={key} onPick={replace} />
  ) : undefined;
}

/** The active tab's identity in the bar: an HTML file's source. */
export function identityOfTab(key: string): ReactNode {
  const ref = tileRefOfKey(key);
  if (ref?.kind !== "file" || !/\.html?$/i.test(ref.path)) return undefined;
  return <HtmlSourceIdentity source={`${ref.team} · ${ref.org}`} />;
}

/** A tab's ⋯ and right-click items: a diff's, for its worktree. */
export function menuOfTab(key: string): ReactNode {
  return tileRefOfKey(key)?.kind === "diff" ? <DiffTabMenuOf tileKey={key} /> : undefined;
}
