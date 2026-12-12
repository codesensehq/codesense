// SPDX-License-Identifier: MIT
/**
 * The Foreman. With tiles on it is the Foreman workspace, which every way to the Foreman shows
 * and every app start lands on. With tiles off it is the bundled Foreman page, opened as one
 * centre tab in the CodeSense docs team. App start, the identity menu and the palette all come
 * through here, so there is never more than one (a tab opens by its path, and an open one is
 * focused).
 */
import { restorePaneWorkspaces } from "@/features/shell/slots/pane-workspaces";
import { toast } from "sonner";

import {
  openCodesenseDocsLanding,
  openCodesenseSetup,
} from "@/features/org/lib/codesense-docs-landing";
import { applyFirstLaunchSlotDefaults } from "@/features/shell/slots/slot-defaults";
import { landOnForeman, showForemanWorkspace } from "@/features/viewer/lib/named-workspaces-app";
import {
  CODESENSE_DOCS_FOREMAN_PAGE,
  CODESENSE_DOCS_SLUG,
  CODESENSE_DOCS_TEAM,
  pickStartLanding,
} from "@/shared/lib/codesense-docs";
import { FOREMAN_AGENT } from "@/shared/lib/foreman-workspace";
import { logger } from "@/shared/lib/logger";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { join } from "@/shared/lib/path";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** The role the Foreman reads its mail from. */
export const FOREMAN_ROLE = "codesense-foreman";

/** Whether `agent`, a saved agent id (bare or qualified, with or without `@revision`), is the
 *  Foreman's: the page's own rule (`runsAny` in its identity module). */
export function isForemanAgent(agent: string | null | undefined): boolean {
  const id = agent?.split("@")[0]?.trim();
  return !!id && (id === FOREMAN_AGENT || id.endsWith(`/${FOREMAN_AGENT}`));
}

function foremanPagePath(): string | null {
  const docs = useOrgStore.getState().orgs.find((o) => o.slug === CODESENSE_DOCS_SLUG);
  return docs ? join(docs.org_root, CODESENSE_DOCS_FOREMAN_PAGE) : null;
}

/** Shows the Foreman: its workspace with tiles on, else its tab (opened, or focused when it is
 *  open). Until the docs repo is connected, or when it can't open, a toast says why. */
export function openForeman(): Promise<void> {
  return openForemanIn();
}

/** `openForeman`, with the Foreman shown nowhere opening in area `area`; one shown anywhere is
 *  only focused. */
export function openForemanIn(area?: string): Promise<void> {
  return (async () => {
    const path = foremanPagePath();
    if (!path) {
      toast.info("The Foreman runs from the CodeSense docs, which aren't connected");
      return;
    }
    if (await tilesEnabled()) {
      const show = await showForemanWorkspace(area);
      if (!show.shown) toast.error(`Couldn't open the Foreman workspace: ${show.reason}`);
      return;
    }
    openForemanPage(path);
  })();
}

function openForemanPage(path: string): void {
  try {
    openFileInTeam({ org: CODESENSE_DOCS_SLUG, team: CODESENSE_DOCS_TEAM, path }, { newTab: true });
  } catch (e) {
    logger.warn("viewer", `open the Foreman failed: ${String(e)}`);
    toast.error(`Couldn't open the Foreman: ${e instanceof Error ? e.message : String(e)}`);
  }
}

let startLandingDone = false;

/** Test seam: forget that this app start has already landed. */
export function resetStartLanding(): void {
  startLandingDone = false;
}

/**
 * Open what a start lands on, once per app start: a later org refresh (a repo attached) must
 * not pull the user back to it. With tiles on that is the Foreman workspace, first launch
 * included; a first launch places the slot defaults first (the Foreman in right), and the
 * landing leaves it where an area shows it, with main showing the setup page beside it. With
 * tiles off it is what `pickStartLanding` picks, and the very first launch (`firstLaunch`) opens
 * the setup page instead, whatever the Foreman setting says.
 */
export async function openStartLanding(readmePath: string, firstLaunch = false): Promise<void> {
  // Every landing needs the docs repo: wait for a discovery that has loaded it.
  if (startLandingDone) return;
  const foremanPath = foremanPagePath();
  if (!foremanPath) return;
  startLandingDone = true;
  const placed = await applyFirstLaunchSlotDefaults(firstLaunch);
  // What the agent or the person left in the right and bottom panes comes back.
  if (!placed) await restorePaneWorkspaces();
  if (await landOnForeman()) {
    if (placed) openCodesenseSetup({ landing: true });
    return;
  }
  if (firstLaunch) {
    openCodesenseSetup({ landing: true });
    return;
  }
  const landing = pickStartLanding({
    orgs: useOrgStore.getState().orgs,
    openForemanOnStart: useViewerStore.getState().settings.openForemanOnStart,
  });
  if (landing === "foreman") openCodesenseDocsLanding(foremanPath);
  else if (landing === "readme") openCodesenseDocsLanding(readmePath);
}
