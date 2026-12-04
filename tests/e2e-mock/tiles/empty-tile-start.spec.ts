// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A workspace tile with no tabs (`?tiles=on`) shows its empty body, and both of its buttons take a
 * real click: "Start an agent" opens the launch sheet and "New terminal" opens a terminal in the
 * tile. The body's grid lies over the empty state; while there are no tabs it must not take the
 * click. Once a tab is open, the grid takes clicks again. No `force`: Playwright's hit test is the
 * point.
 */

// The agents world's team and its empty scratch workspace.
const TEAM_KEY = "acme/widgets:default";
const SCRATCH = "generic:/mock/users/4242/orgs/acme/widgets/default/content/scratch";

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** The scratch tile on screen. */
const tile = (page: Page) => page.locator(`[data-tile-body="${SCRATCH}"][data-tile-shown="true"]`);

/** The tile whose body holds keyboard focus, or null. */
const focusedTile = (page: Page) =>
  page.evaluate(
    () =>
      document.activeElement?.closest("[data-tile-body]")?.getAttribute("data-tile-body") ?? null,
  );

/** Opens the app with the scratch workspace as the only tile, active and never used. */
async function openSoleScratch(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  await page.evaluate(
    ([teamKey, ws, tree]) => {
      const store = window.__stores!.useViewerStore.getState();
      store.switchWorkspace(teamKey, ws);
      store.commitForegroundTileTree(teamKey, tree as never, { gesture: "tile.open" });
    },
    [TEAM_KEY, SCRATCH, leaf(SCRATCH)] as const,
  );
  await expect(tile(page).getByTestId("workspace-terminal-empty")).toBeVisible();
  await expect(tile(page).getByRole("tab")).toHaveCount(0);
}

test("Start an agent in an empty tile opens the launch sheet @p0", async ({ page }) => {
  await openSoleScratch(page);
  await tile(page).getByTestId("workspace-terminal-empty-start-agent").click();
  await expect(page.getByTestId("agent-launch-sheet")).toBeVisible();
});

test("New terminal in an empty tile opens a terminal, and its pane takes clicks @p0", async ({
  page,
}) => {
  await openSoleScratch(page);
  await tile(page).getByTestId("workspace-terminal-empty-new").click();
  await expect(tile(page).getByRole("tab")).toHaveCount(1);
  await expect(tile(page).getByTestId("workspace-terminal-empty")).toHaveCount(0);
  // With a tab, the grid is back in front: a click on the terminal lands in it.
  const terminal = tile(page).locator(".xterm").first();
  await expect(terminal).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await terminal.click();
  await expect.poll(() => focusedTile(page)).toBe(SCRATCH);
});
