// SPDX-License-Identifier: MIT
/**
 * The `tab` kind in the one-item host: a moved file, dashboard, story page or inbox message
 * tab, full-window under a slim caption bar, read-only.
 *
 * The body is `main`'s own dispatch, `renderViewer`, with the props `main` would pass: the
 * team's content root (asked of Rust once per team, since a satellite runs no org discovery;
 * a quiet loading state until it answers, never an empty root) through `resolveFileSource`,
 * and the refresh key and changed paths the satellite's file-change listener bumps. An open
 * from the body goes to `main` (`openInMain`).
 *
 * The caption bar is the window's drag region: the item's name, its team as a label, and ⋯
 * with Move into Main Window and Close (with the close action's key, once one is bound). The
 * window's native title is the item's name and its
 * team (`useSatelliteTitle`).
 */
import { MoreHorizontal } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { teamAllContextId } from "@/shared/lib/context-model";
import { currentWindow } from "@/shared/lib/current-window";
import { resolveFileSource } from "@/shared/lib/file-source";
import { logger } from "@/shared/lib/logger";
import { renderViewer } from "@/shared/lib/render-viewer";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { resolveVirtualTabTitle } from "@/shared/lib/virtual-viewer-registry";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

import { itemName, type ItemKey } from "./item-key";
import {
  knownTeamContentRoot,
  MOVE_INTO_MAIN_WINDOW,
  moveItemToMain,
  openInMain,
  teamContentRoot,
} from "./move-commands";
import { CLOSE_ITEM_ACTION, closeItem } from "./move-item";
import { refreshKeyForItem } from "./path-listeners";

const VIRTUAL_SCHEME = "virtual://";

/** The item's name as its tab shows it: a virtual tab's title, else the file name. */
export function satelliteItemName(key: ItemKey): string {
  return resolveVirtualTabTitle(key.id) ?? itemName(key);
}

/** The window title for a tab item: "mockups.html · Docs". */
export function satelliteItemTitle(key: ItemKey, teamName: string): string {
  const name = satelliteItemName(key);
  return teamName ? `${name} · ${teamName}` : name;
}

/** Sets this satellite's native title. Every satellite sets it here, and nothing else does. */
function useSatelliteTitle(title: string): void {
  useEffect(() => {
    currentWindow()
      .setTitle(title)
      .catch((e: unknown) => logger.warn("windows", `set title failed: ${String(e)}`));
  }, [title]);
}

type Root = { kind: "loading" } | { kind: "ready"; path: string } | { kind: "unavailable" };

const rootOf = (team: string): Root => {
  const path = knownTeamContentRoot(team);
  return path === undefined ? { kind: "loading" } : { kind: "ready", path };
};

/** The content root of the team key `team`; one already answered is ready at once. */
function useTeamContentRoot(team: string): Root {
  const [root, setRoot] = useState<{ team: string; root: Root }>(() => ({
    team,
    root: rootOf(team),
  }));
  useEffect(() => {
    let live = true;
    teamContentRoot(team).then(
      (path) => live && setRoot({ team, root: { kind: "ready", path } }),
      () => live && setRoot({ team, root: { kind: "unavailable" } }),
    );
    return () => {
      live = false;
    };
  }, [team]);
  return root.team === team ? root.root : rootOf(team);
}

/** The tab's body: `renderViewer` with the props `main` would pass. */
function SatelliteTabBody({ item }: { item: ItemKey }): ReactNode {
  const root = useTeamContentRoot(item.team);
  const refreshPath = refreshKeyForItem(item);
  const refreshKey = useFileRefreshStore((s) => s.contentRefreshKeys[refreshPath] ?? 0);
  const changedPaths = useFileRefreshStore((s) => s.lastChangedContextFile[refreshPath] ?? null);
  // A virtual tab renders from its path and needs no content root.
  const virtual = item.id.startsWith(VIRTUAL_SCHEME);
  if (!virtual && root.kind === "loading") {
    return <div data-satellite-loading aria-busy="true" className="h-full w-full" />;
  }
  if (!virtual && root.kind === "unavailable") {
    return (
      <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">
        This team isn’t available. Move the tab back to the main window to open it.
      </div>
    );
  }
  const teamRoot = root.kind === "ready" ? root.path : "";
  const { orgSlug, teamName } = parseTeamKey(item.team);
  const teamContentPath = teamRoot
    ? resolveFileSource(item.id, {
        repoPath: teamAllContextId(orgSlug, teamName ?? ""),
        repoName: "",
        contextRepoPath: "",
        teamContentPath: teamRoot,
        mainDoc: "",
      }).contentRoot
    : "";
  return renderViewer(
    {
      hostTeamKey: item.team,
      filePath: item.id,
      refreshKey,
      teamContentPath,
      onNavigate: (path, options) =>
        void openInMain({
          team: item.team,
          path,
          ...(options?.openInNewTab ? { openInNewTab: true } : {}),
          ...(options?.hash ? { hash: options.hash } : {}),
        }),
    },
    { changedPaths },
  );
}

/** The slim bar above the item: its name, its team, and ⋯. It is the drag region. */
function SatelliteCaptionBar({ item }: { item: ItemKey }): ReactNode {
  const name = satelliteItemName(item);
  const team = parseTeamKey(item.team).teamName ?? "";
  const closeKey = useEffectiveShortcut(CLOSE_ITEM_ACTION.id);
  return (
    <div
      data-satellite-caption
      data-tauri-drag-region
      className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-sm"
    >
      <span data-tauri-drag-region className="min-w-0 truncate font-medium">
        {name}
      </span>
      {team && (
        <span
          data-satellite-team
          data-tauri-drag-region
          className="shrink-0 rounded bg-muted px-1.5 text-xs text-muted-foreground"
        >
          {team}
        </span>
      )}
      <span data-tauri-drag-region className="flex-1 self-stretch" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Actions for ${name}`}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted"
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-48">
          <DropdownMenuItem onSelect={() => void moveItemToMain(item)}>
            {MOVE_INTO_MAIN_WINDOW}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => closeItem(item)}>
            {CLOSE_ITEM_ACTION.label}
            {closeKey && (
              <DropdownMenuShortcut aria-hidden>
                {formatKeystrokeDisplay(closeKey)}
              </DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The `tab` kind's renderer: the caption bar over the body, with the window's title. */
export function SatelliteTabItem({ item }: { item: ItemKey }): ReactNode {
  useSatelliteTitle(satelliteItemTitle(item, parseTeamKey(item.team).teamName ?? ""));
  return (
    <div className="flex h-full w-full flex-col">
      <SatelliteCaptionBar item={item} />
      <div className="min-h-0 flex-1">
        <SatelliteTabBody item={item} />
      </div>
    </div>
  );
}
