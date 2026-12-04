// SPDX-License-Identifier: MIT
import { useMemo } from "react";
import { createPortal } from "react-dom";

import { parseSyntheticRepoKey, workspaceReposForTeam } from "@/shared/lib/build-synthetic-repo";
import { isMainWindow } from "@/shared/lib/current-window";
import { computeTeamGlyphMap } from "@/shared/lib/team-key";
import { useIsLightViewerTheme } from "@/shared/lib/viewer-theme";
import { useOrgStore } from "@/shared/stores/org-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useTilesFlag } from "@/features/shell/components/tile-host-mount";
import { useIsConsole } from "@/shared/hooks/use-is-console";
import { useWorkspaceBarCallbacks } from "../hooks/use-workspace-bar-callbacks";
import { useTeamTree } from "../lib/team-surface-store";
import { isBottomSlot, isMainSlot } from "../lib/terminal-column";
import { AgentsDockToggle } from "./agents-dock-toggle";
import { CliBottomChrome } from "./cli-bottom-chrome";
import { OpenWorkStrip } from "./open-work-strip";
import { SlotLabel } from "./slot-label";
import { WorkspaceTray } from "./workspace-tray";

/**
 * The window's one workspace tray, for the active team (`teamKey`), mounted once in the shell's
 * workbench at the bottom of the left column. In the CLI pane it carries the CLI's controls at
 * its right end; in full screen it portals its top part (the flat switcher, or the epic rail when
 * grouped) into the title bar's slot. Epic grouping reads the team's published pipeline tree.
 *
 * With tiles on the open-work strip takes the tray's place, in the same slot; with tiles off (and
 * until the flag is read) the tray shows as before. With main a slot, the strip is main's
 * workspace pills, portaled into the title bar's cell over main's column: there is no strip row. With the bottom a slot of its own (and main
 * not one), the slot's label leads the strip, in the main window only.
 */
export function SharedWorkspaceTray({ teamKey }: { teamKey: string }) {
  const tree = useTeamTree(teamKey);
  // T.3 D-3: a glyph per source repo, only when the team has two or more. Memoized on the
  // team's repos so the pills get a stable reference.
  const workspaceRepos = useOrgStore((s) => s.workspaceRepos);
  const glyphMap = useMemo(() => {
    const repos = workspaceReposForTeam(workspaceRepos, teamKey);
    if (repos.length < 2) return undefined;
    const slugs: string[] = [];
    for (const r of repos) {
      const parsed = parseSyntheticRepoKey(r.repoPath);
      if (parsed) slugs.push(`${parsed.owner}/${parsed.repo}`);
    }
    return computeTeamGlyphMap(slugs);
  }, [workspaceRepos, teamKey]);
  const isLightTheme = useIsLightViewerTheme();
  const callbacks = useWorkspaceBarCallbacks(teamKey);
  const setWorkspacePaletteOpen = useUiStore((s) => s.setWorkspacePaletteOpen);
  const isConsole = useIsConsole();
  // SW-EW-34/38: the title bar's switcher slot, which the tray fills in full screen.
  const consoleSwitcherSlot = useUiStore((s) => s.consoleSwitcherSlot);
  // With main a slot, the title bar's cell over main's column, which main's pills fill.
  const topRowSlot = useUiStore((s) => s.topRowWorkspaceSlot);
  const mainSlot = useViewerStore(isMainSlot);
  const tiles = useTilesFlag();
  // Under main's slot the strip is main's, and the bottom's header names the bottom.
  const labelled = useViewerStore((s) => isBottomSlot(s) && !isMainSlot(s)) && isMainWindow();

  if (tiles) {
    const topRow = mainSlot && !isConsole;
    const strip = (
      <OpenWorkStrip
        teamKey={teamKey}
        topRow={topRow}
        trailing={isConsole ? undefined : <CliBottomChrome leadingDivider />}
        leading={
          <>
            {labelled && <SlotLabel teamKey={teamKey} />}
            <AgentsDockToggle teamKey={teamKey} />
          </>
        }
      />
    );
    if (topRow) return topRowSlot ? createPortal(strip, topRowSlot) : null;
    if (!isConsole) return strip;
    return consoleSwitcherSlot ? createPortal(strip, consoleSwitcherSlot) : null;
  }

  return (
    <WorkspaceTray
      teamKey={teamKey}
      tree={tree}
      glyphMap={glyphMap}
      isLightTheme={isLightTheme}
      onNewWorkspace={() => setWorkspacePaletteOpen(true)}
      onStoryStatusChange={callbacks.onStoryStatusChange}
      onOpenStoryDoc={callbacks.onOpenStoryDoc}
      // SW-EW-35: in the pane the CLI's controls ride the tray's right end; in full screen they
      // live in the title bar's right cluster instead.
      trailing={isConsole ? undefined : <CliBottomChrome leadingDivider />}
      leading={<AgentsDockToggle teamKey={teamKey} />}
      topChrome={isConsole}
      consoleRailSlot={isConsole ? consoleSwitcherSlot : null}
    />
  );
}
