// SPDX-License-Identifier: MIT
/**
 * The rows of a tile's + New tab menu, with the tiles flag on: exactly Agent…, Terminal, File…
 * (Markdown or HTML), Browser (a web page), Diff, then the built-ins Inbox, Notes, Agents, Settings and Machines
 * (`builtInTileRows`), in that order, each with the key
 * that already does the same where there is one. A built-in joins the tile as a tab, or with ⌥
 * held opens as a new group beside it (`pickNew`, SV-TW-331). Diff shows the workspace's folder, and has no row
 * while the workspace has no folder the tiles can name. Whatever is picked joins this tile as a tab (`NEW_TAB_FOOTER`): the tile is focused first,
 * so the one landing path (`openKeyInTiles`) puts it in front there, focused.
 *
 * Agent… opens a second list, the agents to launch (`useNewTabAgents`); File… opens the file
 * quick open, whose Markdown or HTML pick lands in the tile focused. A dashboard or a story page
 * has no chooser that opens into a tile yet, so neither has a row until one does.
 *
 * In a shown workspace's own tree (a slot area's) the rows are the ones that open into that tree,
 * Inbox and Notes, and Party for a workspace tile (`own`), and Terminal, which starts a shell in
 * that workspace (`own.onNewShell`); an agent and a file still open into the team's tiles, so
 * they have no row there yet. In the team's own tiles, a workspace tile's Terminal row opens the
 * shell as a tab of that tile, as every other tile's does.
 */
import { useAgentRows } from "@/features/agents/lib/agent-names";
import { newBrowserKey, useBrowserEngine } from "@/features/browser/lib/browser-engine";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { openNoteTile } from "@/features/notes/lib/open-note";
import { orderStoryLaunchAgents } from "@/features/story-launch/story-agent-launch";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { BUILT_IN_PAGES, pageTileKey, tileKeyOf } from "@/shared/tiling/tile-kinds";
import type { InstalledAppTile } from "@/tauri/commands";
import { useInstalledAppTiles } from "./installed-app-tiles";

import { diffKeyOfWorkspace } from "./workspace-diff-key";
import { openPartyChat } from "./open-party-tab";
import { partyReason, partyTarget } from "./party-member";
import { openKeyAsNewTile, openKeyInTiles } from "./tile-key-actions";
import { openNewAgentInTile, openNewShellInTile } from "./tile-new-shell";
import { openCodesenseDocs } from "@/features/org/lib/codesense-docs-landing";

/** The line under the rows: where a pick goes. */
export const NEW_TAB_FOOTER = "Joins this tile as a tab";
/** The footer's second line: how a built-in opens as a new group instead. */
export const NEW_GROUP_FOOTER = "Option-click opens a built-in as a new group";

/** A key as drawn (`⌘T`) and as announced (`aria-keyshortcuts`). */
interface NewTabKey {
  display: string;
  aria: string;
}

export interface NewTabRow {
  label: string;
  /** Its identity in the list, when its label may repeat (two apps' tiles can share a name). */
  id?: string;
  /** An image beside the label: an installed app's icon, as a data URI. */
  icon?: string;
  /** The tile key a pick opens, when it is one fixed key (a built-in page, the Inbox, an app). */
  tileKey?: string;
  /** A second line under the label. */
  sub?: string;
  key?: NewTabKey;
  /** Why the row is disabled; unset, it picks. */
  disabled?: string;
  /** What a pick does: opens something in the tile, or shows the agents to launch there. */
  pick: "agents" | (() => void);
  /** With ⌥ held: opens it as a new group beside the tile instead. Unset, ⌥ picks as a click. */
  pickNew?: () => void;
}

/** The built-in pages' rows, for any + menu that opens into the tree of `scopeId` at tile `cell`
 *  (SV-TW-331): Inbox, Notes, Agents, Settings, Machines, Docs and every installed app's tiles, each a tab of the tile on a pick,
 *  or a new group beside it with ⌥ (when no room, a tab). One list, so a workspace-level + can
 *  offer the same, and ⌘P too: with `cell` null a pick opens into the focused tile. */
export function builtInTileRows(
  scopeId: string,
  cell: string | null,
  orgSlug: string,
  apps: readonly InstalledAppTile[] = [],
): NewTabRow[] {
  const row = (label: string, key: string): NewTabRow => ({
    label,
    tileKey: key,
    pick: () => {
      focusTile(scopeId, cell);
      openKeyInTiles(scopeId, key);
    },
    pickNew: () => {
      focusTile(scopeId, cell);
      if (!openKeyAsNewTile(scopeId, key)) openKeyInTiles(scopeId, key);
    },
  });
  // The CodeSense docs are an app too: their README opens as a tab of the focused tile.
  const docs: NewTabRow = {
    label: "Docs",
    pick: () => {
      focusTile(scopeId, cell);
      openCodesenseDocs();
    },
  };
  // Notes opens a note as its own tab: the one being edited, else the most recently changed.
  const notes: NewTabRow = {
    label: "Notes",
    pick: () => {
      focusTile(scopeId, cell);
      void openNoteTile(scopeId);
    },
    pickNew: () => {
      focusTile(scopeId, cell);
      void openNoteTile(scopeId, { newTile: true });
    },
  };
  return [
    row("Inbox", tileKeyOf({ kind: "inbox", org: orgSlug })),
    notes,
    ...BUILT_IN_PAGES.map((page) => row(page.label, pageTileKey(`virtual://${page.name}`) ?? "")),
    docs,
    // Every installed app's tiles, after the built-ins: one row per tile.
    ...apps.map((app) => ({
      ...row(app.title, app.key),
      id: app.key,
      icon: app.icon ?? undefined,
    })),
  ];
}

/** A web page (D65)'s row, opening a new one through `open`; dimmed, saying why, in a build
 *  without the engine, and none while the engine is unknown. */
export function browserRows(
  engine: ReturnType<typeof useBrowserEngine>,
  open: (key: string) => void,
): NewTabRow[] {
  return engine
    ? [
        {
          label: "Browser",
          sub: "A web page in this tile",
          disabled: engine.available ? undefined : (engine.reason ?? "Not in this build"),
          pick: () => open(newBrowserKey()),
        },
      ]
    : [];
}

function keyOf(keystroke: string): NewTabKey | undefined {
  return keystroke
    ? { display: formatKeystrokeDisplay(keystroke), aria: ariaKeyshortcuts(keystroke) }
    : undefined;
}

/** Focuses tile `cell` of tree `scopeId`, so whatever opens next lands there; null leaves the
 *  focus where it is. */
function focusTile(scopeId: string, cell: string | null): void {
  if (cell) useTileFocus.getState().focusTile(scopeId, cell);
}

/** A workspace tile's own terminals and party chat: its Terminal row starts a shell in the
 *  workspace (`onNewShell`), and it has a Party row, dimmed while no agent has joined. */
export interface WorkspaceTileRows {
  workspace: Workspace;
  onNewShell(): void;
}

/** The + New tab rows of tile `cell` in `teamKey`'s tiles, in the tree of `scopeId`; a workspace
 *  tile's (`own`) add Party and open their terminal in the workspace. Inbox, Notes and Diff open
 *  into the tree of `openScope` (default `scopeId`): the caller names it, as a workspace tile an
 *  area shows opens them into that area's own tree, not the team's. */
export function useTileNewTabRows(
  teamKey: string,
  cell: string,
  scopeId: string = teamKey,
  own?: WorkspaceTileRows,
  openScope: string = scopeId,
): NewTabRow[] {
  const partyKey = keyOf(useEffectiveShortcut("viewer.open-group-chat"));
  const partyKind = useInboxSessionsStore((s) =>
    own ? partyTarget(own.workspace, s.sessions).kind : null,
  );
  const terminalKey = keyOf(useEffectiveShortcut("viewer.new-terminal-tab"));
  const fileKey = keyOf(useEffectiveShortcut("nav.quick-open"));
  const open = (key: string) => () => {
    focusTile(openScope, cell);
    openKeyInTiles(openScope, key);
  };
  const browser = browserRows(useBrowserEngine(), (key) => open(key)());
  const { orgSlug } = parseTeamKey(teamKey);
  const focused = useViewerStore(
    (st) => st.workspaces[teamKey]?.find((w) => w.id === st.activeWorkspace?.[teamKey]) ?? null,
  );
  const diffKey = diffKeyOfWorkspace(own?.workspace ?? focused);
  const apps = useInstalledAppTiles(teamKey);
  const intoTree = builtInTileRows(openScope, cell, orgSlug, apps);
  const party: NewTabRow[] =
    own && partyKind
      ? [
          {
            label: "Party",
            key: partyKey,
            disabled: partyReason({ kind: partyKind }) ?? undefined,
            pick: () => {
              focusTile(scopeId, cell);
              openPartyChat(scopeId, own.workspace);
            },
          },
        ]
      : [];
  const terminal: NewTabRow = {
    label: "Terminal",
    key: terminalKey,
    pick: () => {
      // Once tiles are up there is no strip: a shell opens as a tab of this tile, in front and
      // focused, a workspace tile's too. Only a workspace tile in an area's own tree still opens
      // it in the workspace, as tiles there take no new shell yet.
      if (own && scopeId !== teamKey) return own.onNewShell();
      focusTile(teamKey, cell);
      void openNewShellInTile(teamKey, { cell });
    },
  };
  if (scopeId !== teamKey) return [...(own ? [terminal] : []), ...party, ...browser, ...intoTree];
  const agent: NewTabRow = { label: "Agent…", pick: "agents" };
  return [
    // A workspace tile leads with its terminal.
    ...(own ? [terminal, agent] : [agent, terminal]),
    ...party,
    {
      label: "File…",
      sub: "Markdown or HTML",
      key: fileKey,
      pick: () => {
        focusTile(teamKey, cell);
        useUiStore.getState().setFileQuickOpenOpen(true);
      },
    },
    ...browser,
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
