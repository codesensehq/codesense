// SPDX-License-Identifier: MIT
/**
 * The open-work strip's test world: a team with the 14:02 sample day's story workspaces, the
 * set's needs-you items and session rows, and the mocks' shared state. Each strip test file mocks
 * the modules below with `strip` (see `open-work-strip.test.tsx` for the list) and seeds the
 * viewer store with `seedStrip`.
 */
import { SAMPLE_DAY } from "@/app/mock/sample-day";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { sampleDayRows } from "../../lib/story-workspace.test-util";
import { clearTeamTree } from "../../lib/team-surface-store";
import { resetStripSlotsForTests } from "../../stores/strip-slots-store";
import { strip } from "../open-work-strip.test-state";

export const TEAM = "acme:delivery";

export { strip };

/** A story workspace for story `storyId`, its file at `/stories/<id>.md`. */
export const storyWs = (storyId: string): Workspace => ({
  id: `story:${storyId}`,
  kind: "story",
  cwd: `/wt/${storyId}`,
  status: "ready",
  storyId,
  storyFilePath: `/stories/${storyId}.md`,
});

/** A shell workspace (a scratch) at `/scratch/<name>`. */
export const shellWs = (name: string): Workspace => ({
  id: `generic:/scratch/${name}`,
  kind: "generic",
  cwd: `/scratch/${name}`,
  status: "ready",
});

/** Seeds the team's open workspaces (in open order) and the active one. */
export function seedStrip(workspaces: Workspace[], opts: { active?: string } = {}): void {
  useViewerStore.setState({
    workspaces: { [TEAM]: workspaces },
    softClosedWorkspaces: {},
    activeWorkspace: { [TEAM]: opts.active ?? workspaces[0]?.id ?? "" },
    terminalLayout: { ...useViewerStore.getState().terminalLayout, tiles: true },
    trayOrderByTeam: {},
  });
}

/** Resets the mocks' state and the window's slots; the sessions are the sample day's rows and
 *  the needs-you set its Delivery items. */
export function resetStrip(): void {
  strip.tiles = true;
  strip.needs = SAMPLE_DAY.expect.needsYou.map((item) => ({ ...item }));
  strip.crews = new Map();
  strip.stories = {};
  strip.hide.mockClear();
  strip.closeAndKeep.mockClear();
  strip.toggleTerminal.mockClear();
  resetStripSlotsForTests();
  clearTeamTree(TEAM);
  useInboxSessionsStore.setState({ sessions: sampleDayRows() });
}
