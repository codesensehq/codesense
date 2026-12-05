// SPDX-License-Identifier: MIT
import { toast } from "sonner";

import { join } from "@/shared/lib/path";
import { openDocsTab } from "@/features/viewer/lib/docs-page-nav";
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { buildTeamKey, getActiveTeamKey, teamKeyHasTeam } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  CODESENSE_DOCS_README,
  CODESENSE_DOCS_SETUP,
  CODESENSE_DOCS_SLUG,
  CODESENSE_DOCS_TEAM,
} from "@/shared/lib/codesense-docs";

/**
 * Runs `decide` once the org and viewer stores have restored the persisted session, so the
 * launch decision (reopen the last context repo vs. first launch) never races the restore,
 * however long it takes: picking the docs before the last-opened repo is known would
 * overwrite it. Returns a cancel. (Both stores always settle: a failed restore still marks
 * itself loaded, and App's boot watchdog forces a stuck viewer restore.)
 */
export function afterPersistedSelectionRestored(decide: () => void): () => void {
  const loaded = () => useOrgStore.getState().stateLoaded && useViewerStore.getState().stateLoaded;
  if (loaded()) {
    decide();
    return () => {};
  }
  let done = false;
  const check = () => {
    if (done || !loaded()) return;
    done = true;
    stop();
    decide();
  };
  const unsubscribeOrg = useOrgStore.subscribe(check);
  const unsubscribeViewer = useViewerStore.subscribe(check);
  const stop = () => {
    unsubscribeOrg();
    unsubscribeViewer();
  };
  return () => {
    done = true;
    stop();
  };
}

/**
 * A page of the docs repo as a tab of its "Getting started" team. Says why when it can't: the
 * docs repo is not connected, or its team can't be selected. `pathIn` names the page's path
 * from the docs repo root. With main's slot on and a team showing, the page opens as a tile of
 * that team's foreground, keyed by the docs team, and no team switches.
 */
function openDocsPage(
  pathIn: (docsRoot: string) => string,
  options: { keepLayout?: boolean; hash?: string },
): "opened" | "no-docs" | "no-team" {
  const docs = useOrgStore.getState().orgs.find((org) => org.slug === CODESENSE_DOCS_SLUG);
  if (!docs) return "no-docs";
  const org = useOrgStore.getState();
  const inMain = isMainSlot(useViewerStore.getState()) && teamKeyHasTeam(getActiveTeamKey());
  if (
    !inMain &&
    (org.activeOrgSlug !== CODESENSE_DOCS_SLUG || org.activeTeamName !== CODESENSE_DOCS_TEAM)
  ) {
    org.setActiveTeamIn(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM);
  }
  const { activeOrgSlug, activeTeamName } = useOrgStore.getState();
  if (!inMain && (activeOrgSlug !== CODESENSE_DOCS_SLUG || activeTeamName !== CODESENSE_DOCS_TEAM))
    return "no-team";
  const teamKey = buildTeamKey(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM);
  useViewerStore.getState().openFile(teamKey, "", pathIn(docs.org_root), {
    ...(options.keepLayout ? { keepLayout: true } : {}),
    ...(options.hash ? { hash: options.hash } : {}),
  });
  return "opened";
}

/**
 * A start-up landing: open `path` (the Foreman page or the README) in the CodeSense docs
 * repo's "Getting started" team as the active tab. No modal, no welcome screen. A landing,
 * not the user's open: full-screen CLI stays on.
 */
export function openCodesenseDocsLanding(path: string): void {
  openDocsPage(() => path, { keepLayout: true });
}

/**
 * The CodeSense setup page, opened as a tab in the docs team. First launch lands here
 * (not a user's open, so full-screen CLI stays on); the identity menu row and the palette
 * item reopen it. The page owns the agent: an open tab is simply focused (its live agent
 * is reused), and a tab with none launches `/codesense-setup`, which reads the setup
 * ledger and carries on at the first step not done. `resume` adds the `#resume` route,
 * so a fresh launch says `resume` instead of treating the open as a first one.
 * False when the page can't open; a reopen (not a landing) says why in a toast.
 */
export function openCodesenseSetup(options: { resume?: boolean; landing?: boolean } = {}): boolean {
  const result = openDocsPage((root) => join(root, CODESENSE_DOCS_SETUP), {
    keepLayout: options.landing,
    hash: options.resume ? "#resume" : undefined,
  });
  if (result !== "opened" && !options.landing) {
    toast.info(
      result === "no-docs" ? "CodeSense docs aren't connected yet" : "Couldn't open the setup page",
    );
  }
  return result === "opened";
}

/**
 * Help ▸ CodeSense Documentation, the identity menu's App row, the nav's Docs row and the
 * `help.docs` action: the docs README as a file tab of the tiles on screen (`openDocsTab`), the
 * one already open focused where it is, and no team switches. With no tiles it is a tab of the
 * docs team, and the window switches to the docs repo to show it, unless main's slot shows it
 * as a tile (`openDocsPage`). Says why in a toast when it can't open.
 */
export function openCodesenseDocs(): boolean {
  const docs = useOrgStore.getState().orgs.find((org) => org.slug === CODESENSE_DOCS_SLUG);
  if (
    docs &&
    openDocsTab(
      getActiveTeamKey(),
      buildTeamKey(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_TEAM),
      join(docs.org_root, CODESENSE_DOCS_README),
    )
  )
    return true;
  const result = openDocsPage((root) => join(root, CODESENSE_DOCS_README), {});
  if (result !== "opened") {
    toast.info(
      result === "no-docs" ? "CodeSense docs aren't installed" : "Couldn't open the CodeSense docs",
    );
  }
  return result === "opened";
}
