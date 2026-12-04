// SPDX-License-Identifier: MIT
/**
 * A satellite that renders a workspace or group (`shell: true` with the tiles flag on): today's
 * `TitleBar`, the open-work strip with this window's "window ‹n›" chip in its one slot, and
 * the tile host, which mounts only the bodies this window owns. The window role is
 * `satellite` (`windowRole()`), so the pinned edge draws no pins and no pane host mounts.
 *
 * What it shows comes from the slice: its `layoutRef` names the team foreground it switches its
 * own window store to. With nothing to show (a `null` Layout, or a group that no longer exists)
 * it asks for its repo's Home with `auto`; when another window holds Home it draws "Home is
 * showing in window ‹n›" with Go to window. A shown group with no tile draws "Nothing in this
 * window".
 *
 * The window's active org follows its slice's `repo`; the satellite's org store never saves it.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { TileHostMount, WorkspaceTileCloseRule } from "@/features/shell/components/tile-host-mount";
import { TitleBar } from "@/features/shell/components/title-bar";
import { useCliRepoPath } from "@/features/viewer/hooks/use-cli-repo-path";
import {
  useWorkspaceCycleIntercept,
  type WorkspaceCycleInterceptDeps,
} from "@/features/viewer/hooks/use-workspace-cycle-intercept";
import { OpenWorkStrip } from "@/features/viewer/components/open-work-strip";
import { closeCurrentWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  selectForegroundTileRoot,
  shownGroupsOf,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { windowFocus, windowShowMain } from "@/tauri/commands";

import { useSatelliteTitle } from "./satellite-tab-item";
import { satelliteGate } from "./satellite-shortcuts";
import { setShellShown } from "./shell-shown";
import { askHome, resolveLayoutRef, type Shown } from "./shell-layout";
import type { SliceView } from "./slice";
import { windowNumberOf } from "./window-list";
import { windowRole } from "./window-role";

/** What the shell draws: resolving, a shown target, or Home held by another window. */
export type ShellState =
  | { kind: "resolving" }
  | { kind: "showing"; shown: Shown }
  | { kind: "home-elsewhere"; holder: string; number: number | null };

/** The shell's title: "‹group› · ‹repo›", or "Window" when it shows nothing. */
export function shellTitle(state: ShellState, repo: string | null | undefined): string {
  if (state.kind !== "showing") return "Window";
  return repo ? `${state.shown.name} · ${repo}` : state.shown.name;
}

/** Works out what window `label` shows for `layoutRef`: the target it names, else its Home
 *  through the registry with `auto`. */
export async function settleShell(
  label: string,
  layoutRef: string | null,
  teamKey: string,
  groups: Parameters<typeof resolveLayoutRef>[2],
): Promise<ShellState> {
  if (layoutRef !== null) {
    const shown = await resolveLayoutRef(layoutRef, teamKey, groups);
    if (shown) return { kind: "showing", shown };
  }
  const home = await askHome(label, teamKey);
  if (home.kind === "elsewhere") {
    return {
      kind: "home-elsewhere",
      holder: home.holder,
      number: await windowNumberOf(home.holder),
    };
  }
  // Shown: the next slice names Home. Refused: the window keeps showing nothing.
  return { kind: "resolving" };
}

/** Points this window's store at `shown`: Home is the flat foreground, a group its rail. */
function showIn(shown: Shown): void {
  const store = useViewerStore.getState();
  const { teamKey, railKey } = shown.target;
  if (railKey === null) store.setTrayMode(teamKey, "flat");
  else store.switchGroup(teamKey, railKey);
}

function WindowChip({ number }: { number: number | undefined }): ReactNode {
  if (!number) return null;
  return (
    <span data-window-chip className="shrink-0 px-2 text-xs text-muted-foreground">
      window {number}
    </span>
  );
}

const SURFACE =
  "flex h-full w-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground";

function HomeElsewhere({ holder, number }: { holder: string; number: number | null }): ReactNode {
  return (
    <div role="status" className={SURFACE}>
      <p className="text-foreground">Home is showing in window {number ?? "?"}</p>
      <p>This window's last item closed, and Home is open elsewhere.</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          void windowFocus(holder).catch((e) => logger.warn("windows", `focus failed: ${e}`))
        }
      >
        Go to window
      </Button>
    </div>
  );
}

function NothingHere(): ReactNode {
  return (
    <div className={SURFACE}>
      <p className="text-foreground">Nothing in this window</p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void windowShowMain().catch((e) => logger.warn("windows", `show main failed: ${e}`))
          }
        >
          Go to main window
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            void closeCurrentWindow().catch((e) => logger.warn("windows", `close failed: ${e}`))
          }
        >
          Close window
        </Button>
      </div>
    </div>
  );
}

/** The shell's cycle intercept: this window's gate, and each chord's own action. */
const SHELL_INTERCEPT_DEPS: WorkspaceCycleInterceptDeps = {
  gate: satelliteGate,
  run: (action) => action.run(),
};

export function SatelliteShell({ slice }: { slice: SliceView }): ReactNode {
  const teamKey = useActiveTeamKey();
  const groups = useViewerStore((s) => shownGroupsOf(s, teamKey));
  const empty = useViewerStore((s) => selectForegroundTileRoot(s, teamKey) === null);
  const [state, setState] = useState<ShellState>({ kind: "resolving" });
  const { label, layoutRef, repo } = slice;
  const activeOrg = useOrgStore((s) => s.activeOrgSlug);

  useEffect(() => {
    if (repo && repo !== activeOrg) useOrgStore.getState().setActiveOrg(repo);
  }, [repo, activeOrg]);

  useEffect(() => {
    let live = true;
    void (async () => {
      // The shell draws only with the flag on; a `shell: true` slice with it off never asks.
      if (!(await tilesEnabled())) return;
      const next = await settleShell(label, layoutRef, teamKey, groups);
      if (!live) return;
      if (next.kind === "showing") showIn(next.shown);
      setState(next);
    })().catch((e) => logger.warn("windows", `shell layout not settled: ${e}`));
    return () => {
      live = false;
    };
  }, [label, layoutRef, teamKey, groups]);

  const shownKind =
    state.kind === "showing" ? (state.shown.target.railKey === null ? "home" : "group") : null;
  useEffect(() => {
    setShellShown(shownKind);
    return () => setShellShown(null);
  }, [shownKind]);
  // Cycle chords stop before the PTY, under this window's gate, for the terminals under the
  // host below (its repo path is the shown workspace's, or the window's repo's for a group).
  const repoPath = useCliRepoPath(teamKey);
  useWorkspaceCycleIntercept(teamKey ? repoPath : null, SHELL_INTERCEPT_DEPS);

  useSatelliteTitle(shellTitle(state, repo));
  const chip = useMemo(() => <WindowChip number={slice.number} />, [slice.number]);

  let body: ReactNode = null;
  if (state.kind === "home-elsewhere") body = <HomeElsewhere {...state} />;
  else if (state.kind === "showing" && empty) body = <NothingHere />;
  else if (state.kind === "showing") {
    // Its tiles, and the rule that closes the ones the owner map gives this window once their
    // last tab ends, as main's terminal section mounts it.
    body = (
      <>
        <WorkspaceTileCloseRule teamKey={teamKey} />
        <TileHostMount teamKey={teamKey} />
      </>
    );
  }

  return (
    <div data-window-role={windowRole()} className="flex h-full w-full flex-col">
      <TitleBar />
      <OpenWorkStrip teamKey={teamKey} satellite leading={chip} />
      <div data-xterm-host data-repo-path={repoPath} className="relative min-h-0 flex-1">
        {body}
      </div>
    </div>
  );
}
