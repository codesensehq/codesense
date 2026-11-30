// SPDX-License-Identifier: MIT
/**
 * The rows of a tile's + New tab menu, with the tiles flag on: exactly Agent…, Terminal, File…
 * (Markdown or HTML), Dashboard…, Story page…, Note and Inbox, in that order, each with the key
 * that already does the same where there is one. There is no Diff row: a diff opens from its story
 * page. Whatever is picked joins this tile as a tab (`NEW_TAB_FOOTER`): the tile is focused first,
 * so the one landing path (`openKeyInTiles`) puts it in front there, focused.
 *
 * Agent… opens a second list, the agents to launch (`useNewTabAgents`); File… opens the file
 * quick open, whose Markdown or HTML pick lands in the tile focused. Dashboard… and Story page…
 * have no chooser that opens into a tile yet, so they are drawn disabled and say so.
 */
import { useAgentRows } from "@/features/agents/lib/agent-names";
import { orderStoryLaunchAgents } from "@/features/story-launch/story-agent-launch";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useUiStore } from "@/shared/stores/ui-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";

import { openKeyInTiles } from "./tile-key-actions";
import { openNewAgentInTile, openNewShellInTile } from "./tile-new-shell";

/** The line under the rows: where a pick goes. */
export const NEW_TAB_FOOTER = "Joins this tile as a tab";

/** Why a row with no opener into a tile yet is disabled. */
export const NOT_IN_TILE_YET = "Not available in a tile yet";

/** A key as drawn (`⌘T`) and as announced (`aria-keyshortcuts`). */
export interface NewTabKey {
  display: string;
  aria: string;
}

export interface NewTabRow {
  label: string;
  /** A second line under the label. */
  sub?: string;
  key?: NewTabKey;
  /** Why the row is disabled; unset, it picks. */
  disabled?: string;
  /** What a pick does: opens something in the tile, or shows the agents to launch there. */
  pick: "agents" | (() => void);
}

function keyOf(keystroke: string): NewTabKey | undefined {
  return keystroke
    ? { display: formatKeystrokeDisplay(keystroke), aria: ariaKeyshortcuts(keystroke) }
    : undefined;
}

/** Focuses tile `cell` of `teamKey`, so whatever opens next lands there. */
function focusTile(teamKey: string, cell: string): void {
  useTileFocus.getState().focusTile(teamKey, cell);
}

/** The + New tab rows of tile `cell` in `teamKey`'s tiles. */
export function useTileNewTabRows(teamKey: string, cell: string): NewTabRow[] {
  const terminalKey = keyOf(useEffectiveShortcut("viewer.new-terminal-tab"));
  const fileKey = keyOf(useEffectiveShortcut("nav.quick-open"));
  const open = (key: string) => () => {
    focusTile(teamKey, cell);
    openKeyInTiles(teamKey, key);
  };
  const { orgSlug } = parseTeamKey(teamKey);
  return [
    { label: "Agent…", pick: "agents" },
    {
      label: "Terminal",
      key: terminalKey,
      pick: () => {
        focusTile(teamKey, cell);
        void openNewShellInTile(teamKey, { cell });
      },
    },
    {
      label: "File…",
      sub: "Markdown or HTML",
      key: fileKey,
      pick: () => {
        focusTile(teamKey, cell);
        useUiStore.getState().setFileQuickOpenOpen(true);
      },
    },
    { label: "Dashboard…", disabled: NOT_IN_TILE_YET, pick: () => {} },
    { label: "Story page…", disabled: NOT_IN_TILE_YET, pick: () => {} },
    { label: "Note", pick: open(tileKeyOf({ kind: "notes" })) },
    { label: "Inbox", pick: open(tileKeyOf({ kind: "inbox", org: orgSlug })) },
  ];
}

/** An agent Agent… lists. */
export interface NewTabAgent {
  agentKey: string;
  name: string;
  /** Where it is from, when not this team (built-in, personal, another team). */
  place: string | null;
  /** Launches it into the tile. */
  pick(): void;
}

/** The agents + New tab's Agent… launches into tile `cell`, this team's first, as the new terminal
 *  chooser orders them; and the last read's error. */
export function useNewTabAgents(
  teamKey: string,
  cell: string,
): { agents: NewTabAgent[]; error: string | null } {
  const { rows, error } = useAgentRows();
  const agents = orderStoryLaunchAgents(rows, teamKey).map((agent) => ({
    agentKey: agent.agentKey,
    name: agent.name,
    place: agent.place,
    pick: () => {
      focusTile(teamKey, cell);
      void openNewAgentInTile(teamKey, { cell }, agent.agentKey);
    },
  }));
  return { agents, error };
}
