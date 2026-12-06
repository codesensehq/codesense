// SPDX-License-Identifier: MIT
/**
 * The rows of a tile's + New tab menu, with the tiles flag on: exactly Agent…, Terminal, File…
 * (Markdown or HTML), Diff, Inbox and Notes, in that order, each with the key
 * that already does the same where there is one. Diff shows the workspace's folder, and has no row
 * while the workspace has no folder the tiles can name. Whatever is picked joins this tile as a tab (`NEW_TAB_FOOTER`): the tile is focused first,
 * so the one landing path (`openKeyInTiles`) puts it in front there, focused.
 *
 * Agent… opens a second list, the agents to launch (`useNewTabAgents`); File… opens the file
 * quick open, whose Markdown or HTML pick lands in the tile focused. A dashboard or a story page
 * has no chooser that opens into a tile yet, so neither has a row until one does.
 *
 * In a shown workspace's own tree (a slot area's) the rows are the ones that open into that tree,
 * Inbox and Notes; a terminal, an agent and a file still open into the team's tiles, so they have no
 * row there yet.
 */
import { useAgentRows } from "@/features/agents/lib/agent-names";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { orderStoryLaunchAgents } from "@/features/story-launch/story-agent-launch";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";

import { areaShowing, useSlotAreas } from "@/features/shell/slots/slot-areas";
import { workspaceKey } from "@/shared/lib/workspace-key";

import { diffKeyOfWorkspace } from "./workspace-diff-key";
import { openPartyChat } from "./open-party-tab";
import { partyReason, partyTarget } from "./party-member";
import { openKeyInTiles } from "./tile-key-actions";
import { openNewAgentInTile, openNewShellInTile } from "./tile-new-shell";

/** The line under the rows: where a pick goes. */
export const NEW_TAB_FOOTER = "Joins this tile as a tab";

/** A key as drawn (`⌘T`) and as announced (`aria-keyshortcuts`). */
interface NewTabKey {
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

/** Focuses tile `cell` of tree `scopeId`, so whatever opens next lands there. */
function focusTile(scopeId: string, cell: string): void {
  useTileFocus.getState().focusTile(scopeId, cell);
}

/** A workspace tile's own terminals and party chat: its Terminal row starts a shell in the
 *  workspace (`onNewShell`), and it has a Party row, dimmed while no agent has joined. */
export interface WorkspaceTileRows {
  workspace: Workspace;
  onNewShell(): void;
}

/** The + New tab rows of tile `cell` in `teamKey`'s tiles, in the tree of `scopeId`; a workspace
 *  tile's (`own`) add Party and open their terminal in the workspace. */
export function useTileNewTabRows(
  teamKey: string,
  cell: string,
  scopeId: string = teamKey,
  own?: WorkspaceTileRows,
): NewTabRow[] {
  const partyKey = keyOf(useEffectiveShortcut("viewer.open-group-chat"));
  const partyKind = useInboxSessionsStore((s) =>
    own ? partyTarget(own.workspace, s.sessions).kind : null,
  );
  const terminalKey = keyOf(useEffectiveShortcut("viewer.new-terminal-tab"));
  const fileKey = keyOf(useEffectiveShortcut("nav.quick-open"));
  // A workspace tile an area shows opens Inbox and Notes into that area's own tree, as its joined
  // tiles' menus do, not into the team's.
  const area = own ? workspaceKey(teamKey, own.workspace) : null;
  const treeScope = useSlotAreas((s) => (area && areaShowing(s, area) !== null ? area : scopeId));
  const open = (key: string) => () => {
    focusTile(treeScope, cell);
    openKeyInTiles(treeScope, key);
  };
  const { orgSlug } = parseTeamKey(teamKey);
  const focused = useViewerStore(
    (st) => st.workspaces[teamKey]?.find((w) => w.id === st.activeWorkspace?.[teamKey]) ?? null,
  );
  const diffKey = diffKeyOfWorkspace(own?.workspace ?? focused);
  const intoTree: NewTabRow[] = [
    { label: "Inbox", pick: open(tileKeyOf({ kind: "inbox", org: orgSlug })) },
    { label: "Notes", pick: open(tileKeyOf({ kind: "notes" })) },
  ];
  if (scopeId !== teamKey) return intoTree;
  const agent: NewTabRow = { label: "Agent…", pick: "agents" };
  const terminal: NewTabRow = {
    label: "Terminal",
    key: terminalKey,
    pick: () => {
      if (own) return own.onNewShell();
      focusTile(teamKey, cell);
      void openNewShellInTile(teamKey, { cell });
    },
  };
  return [
    // A workspace tile leads with its terminal.
    ...(own ? [terminal, agent] : [agent, terminal]),
    ...(own && partyKind
      ? [
          {
            label: "Party",
            key: partyKey,
            disabled: partyReason({ kind: partyKind }) ?? undefined,
            pick: () => {
              focusTile(teamKey, cell);
              openPartyChat(teamKey, own.workspace);
            },
          },
        ]
      : []),
    {
      label: "File…",
      sub: "Markdown or HTML",
      key: fileKey,
      pick: () => {
        focusTile(teamKey, cell);
        useUiStore.getState().setFileQuickOpenOpen(true);
      },
    },
    ...(diffKey ? [{ label: "Diff", sub: "This workspace's folder", pick: open(diffKey) }] : []),
    ...intoTree,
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
