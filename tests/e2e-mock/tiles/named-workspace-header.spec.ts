// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { skipForemanLanding, slotShowsInItsProject } from "./fixtures/app-layout";

slotShowsInItsProject(test);
test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A new named workspace is named by its Workspaces list row from the start (`?agents=team&tiles=on`), and
 * draws no story header (a plain group header at most) and no Party chip, with an agent in its
 * room or not: Party chat opens from ⌥⌘G. Creating it keeps the page: no reload, so a caller awaiting it in the page gets its id back.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  // Saved workspaces kept in memory: the mock backend has no store for them.
  await page.evaluate(async () => {
    const records = await import("/src/shared/stores/named-workspaces.ts");
    records.setNamedWorkspacesPersistence({
      list: async () => [],
      put: async () => {},
      delete: async () => {},
    });
  });
});

test("a new named workspace is named by its row in the Workspaces list and draws no story header or Party chip, even with an agent in its room @p0", async ({
  page,
}) => {
  const id = await page.evaluate(async (team) => {
    const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
    return app.newNamedWorkspace(team, { name: "Release prep" });
  }, TEAM_KEY);
  expect(id).toMatch(/^ws:/);
  // Its row in the Workspaces list names it.
  const pill = page
    .getByTestId("workspaces-list")
    .locator("visible=true")
    .getByRole("treeitem", { name: /^Release prep, / })
    .locator(`[data-workspace-row="${id}"]`);
  await expect(pill).toBeVisible();
  // Only a story draws the "Workspace header" toolbar; any other workspace a plain group header.
  const storyHeader = page.getByRole("toolbar", { name: "Workspace header" });
  await expect(storyHeader).toHaveCount(0);

  // An agent's room becomes the workspace, as the host binds it when its tab sits there.
  await page.evaluate(async (room) => {
    const { useInboxSessionsStore } =
      await import("/src/features/inbox/hooks/use-inbox-sessions.ts");
    const s = useInboxSessionsStore.getState();
    const [first, ...rest] = s.sessions;
    if (!first) throw new Error("the agents world has no sessions");
    useInboxSessionsStore.setState({
      sessions: [{ ...first, story: undefined, chatWorkspaceId: room }, ...rest],
    });
  }, id!);
  await expect(pill).toBeVisible();
  await expect(storyHeader).toHaveCount(0);
  await expect(page.getByTestId("workspace-header-party")).toHaveCount(0);
});
