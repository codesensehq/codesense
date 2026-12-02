// SPDX-License-Identifier: MIT
/**
 * The workspace header ⋯'s row for the story's agents that have no tile here: "‹N› agents of
 * this story aren't in this workspace · Show". An agent of another team on the story counts the
 * same. Show opens them as background tabs: each joins the tiles, then the tile focus was on
 * shows and takes focus again. With none the row is absent. Read only while ⋯ is open.
 */
import { useShallow } from "zustand/react/shallow";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { tabsOf } from "@/shared/tiling/tile-tabs";

import { agentKeyOfHandle } from "../lib/session-of-agent-key";
import { ENDED } from "../lib/story-workspace";
import {
  focusedTileOf,
  isKeyInTiles,
  openKeyInTiles,
  tileLayoutOf,
  tryOpenKeyInTiles,
} from "../lib/tile-key-actions";

/** The row's text for `n` agents. */
export function absentAgentsText(n: number): string {
  return n === 1
    ? "1 agent of this story isn't in this workspace"
    : `${n} agents of this story aren't in this workspace`;
}

/** Opens `keys` in `teamKey`'s tiles behind the tab that shows in the focused tile, which shows
 *  and keeps focus. */
function openInBackground(teamKey: string, keys: readonly string[]): void {
  const focused = focusedTileOf(teamKey);
  const shown = focused ? tabsOf(tileLayoutOf(teamKey).cells, focused).active : null;
  for (const key of keys) tryOpenKeyInTiles(teamKey, key);
  if (shown) openKeyInTiles(teamKey, shown);
}

export function AbsentAgentsItem({ teamKey, storyId }: { teamKey: string; storyId: string }) {
  // The story's running agents' keys, one each.
  const keys = useInboxSessionsStore(
    useShallow((s) => [
      ...new Set(
        (s.sessions ?? [])
          .filter((row) => row.story === storyId && !ENDED.has(row.state))
          .flatMap((row) => agentKeyOfHandle(row.handle) ?? []),
      ),
    ]),
  );
  const absent = keys.filter((key) => !isKeyInTiles(teamKey, key));
  if (absent.length === 0) return null;
  return (
    <DropdownMenuItem
      data-testid="workspace-header-absent-agents"
      onSelect={() => openInBackground(teamKey, absent)}
    >
      {`${absentAgentsText(absent.length)} · Show`}
    </DropdownMenuItem>
  );
}
