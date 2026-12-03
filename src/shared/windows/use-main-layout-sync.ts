// SPDX-License-Identifier: MIT
/**
 * Tells the window registry which Layout `main` shows, as a satellite's shell does
 * (`shell-layout.ts`): Home when the team's tray is flat, a named group when it shows one, and
 * nothing for any other rail, which is no file a window shows. The ask is `auto`, so it focuses
 * nothing. With the Layout in the registry, `{focused}` names `main` when it shows the file.
 *
 * When another window already shows the Layout, `main` leaves it for the view it would show next
 * (`leaveShown`) and announces that, so no two windows show one Layout.
 */
import { useEffect } from "react";

import { leaveShown } from "@/features/viewer/lib/group-menu";
import { customGroupId } from "@/features/viewer/lib/workspace-groups";
import { MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { useActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import { activeRailKey, useViewerStore } from "@/shared/stores/viewer-store";
import { windowSetLayout, windowSetRepo } from "@/tauri/commands";

import { layoutRefOf } from "./shell-layout";

export function useMainLayoutSync(): void {
  const teamKey = useActiveTeamKey();
  const slug = useOrgStore((s) => s.activeOrgSlug);
  const railKey = useViewerStore((s) => activeRailKey(s, teamKey));
  const isFile = railKey === null || customGroupId(railKey) !== null;

  useEffect(() => {
    if (slug === null) return;
    let live = true;
    void (async () => {
      if (!(await tilesEnabled())) return;
      // The Layout is refused for a window with no repo, so main's goes first.
      await windowSetRepo(MAIN_WINDOW_LABEL, slug);
      const ref = isFile ? await layoutRefOf({ kind: "foreground", teamKey, railKey }) : null;
      const out = await windowSetLayout(MAIN_WINDOW_LABEL, ref, { auto: true });
      if (live && (out.focused ?? out.pending)) leaveShown(teamKey, railKey);
    })().catch((e: unknown) => logger.warn("windows", `main's Layout not announced: ${String(e)}`));
    return () => {
      live = false;
    };
  }, [slug, teamKey, railKey, isFile]);
}
