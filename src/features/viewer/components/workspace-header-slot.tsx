// SPDX-License-Identifier: MIT
/**
 * The workspace header ⋯'s row for the story's agents that have no tile here: "‹N› agents of
 * this story aren't in this workspace · Show". An agent of another team on the story counts the
 * same. Show opens them as background tabs: each joins the tiles, then the tile focus was on
 * shows and takes focus again. With no tile that takes tabs the first shows where its session
 * is, and with every tile full the status line says so. With none the row is absent. Read only
 * while ⋯ is open.
 */
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { goToSession } from "@/features/inbox/actions";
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
  type TileOpen,
} from "../lib/tile-key-actions";

/** The row's text for `n` agents. */
export function absentAgentsText(n: number): string {
  return n === 1
    ? "1 agent of this story isn't in this workspace"
    : `${n} agents of this story aren't in this workspace`;
}

/** Opens `handles`' agents in `teamKey`'s tiles behind the tab that shows in the focused tile,
 *  which shows and keeps focus. With no tile that takes tabs, the first is shown where its
 *  session is; with every tile full, the status line says so. */
function openInBackground(teamKey: string, handles: ReadonlyMap<string, string>): void {
  const focused = focusedTileOf(teamKey);
  const shown = focused ? tabsOf(tileLayoutOf(teamKey).cells, focused).active : null;
  const left = new Map<string, TileOpen>();
  for (const key of handles.keys()) {
    const opened = tryOpenKeyInTiles(teamKey, key);
    if (opened === "off" || opened === "full") left.set(key, opened);
  }
  if (shown) openKeyInTiles(teamKey, shown);
  const [first] = left;
  if (!first) return;
  const [key, why] = first;
  // As a tile host open does: the full line from `openKeyInTiles`, else the session itself.
  if (why === "full") openKeyInTiles(teamKey, key);
  else void goToSession(handles.get(key)!);
}

export function AbsentAgentsItem({ teamKey, storyId }: { teamKey: string; storyId: string }) {
  const sessions = useInboxSessionsStore((s) => s.sessions);
  // The story's running agents with no tile here, each key with its handle.
  const absent = new Map<string, string>();
  for (const row of sessions ?? []) {
    if (row.story !== storyId || ENDED.has(row.state)) continue;
    const key = agentKeyOfHandle(row.handle);
    if (key && !absent.has(key) && !isKeyInTiles(teamKey, key)) absent.set(key, row.handle);
  }
  if (absent.size === 0) return null;
  return (
    <DropdownMenuItem
      data-testid="workspace-header-absent-agents"
      onSelect={() => openInBackground(teamKey, absent)}
    >
      {`${absentAgentsText(absent.size)} · Show`}
    </DropdownMenuItem>
  );
}
