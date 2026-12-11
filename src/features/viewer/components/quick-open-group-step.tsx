// SPDX-License-Identifier: MIT
import { useTileFocus } from "@/shared/stores/tile-focus";

import { tileGroupsOf } from "../lib/tile-key-actions";
import { QuickOpenDialog } from "./quick-open-dialog";

/**
 * ⌘P's ⌥↵: asks which group a pick opens in, from the groups on screen in `teamKey`'s tiles (a
 * group a span covers can't take it). The chosen group is focused, then `onPick` opens the pick,
 * which lands in the focused group as any ⌘P pick does.
 */
export function QuickOpenGroupStep({
  teamKey,
  pick,
  onPick,
  onClose,
}: {
  teamKey: string;
  /** The ⌘P pick waiting for a group; null, nothing is asked. */
  pick: string | null;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const groups = pick ? (tileGroupsOf(teamKey) ?? []).filter((group) => !group.coveredBy) : [];
  return (
    <QuickOpenDialog
      open={pick !== null}
      onClose={onClose}
      onSelect={(cell) => {
        if (!pick) return;
        useTileFocus.getState().focusTile(teamKey, cell);
        onPick(pick);
      }}
      items={groups.map((group) => ({ id: group.tileId, label: group.name, sublabel: "Group" }))}
      placeholder="Open in which group?"
      emptyLabel="No groups on screen"
      stripExtension={false}
    />
  );
}
