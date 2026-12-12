// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "../../support/quarantine-playwright";

import {
  activeTeamKey,
  holdLayout,
  mainSlotOn,
  skipForemanLanding,
  slotShowsInItsProject,
} from "./fixtures/app-layout";
import { evaluateRetried } from "./fixtures/evaluate";

slotShowsInItsProject(test);

/**
 * A file tab dragged out of a workspace's tile, with main's content area as the workspace slot
 * (`tilesMainWorkspace`, on the bottom slot): a file opened while main shows only the workspace
 * joins the workspace's tile as a tab, and dragged by that tab to the tile's edge, it leaves the
 * workspace's tabs for a tile of its own beside it.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_ROOT = "/mock/users/4242/orgs/acme/widgets/default/content";
const CONTENT_WS = `generic:${CONTENT_ROOT}`;
const STORY = "story.md";
const DOC = `doc:${TEAM_KEY}/${STORY}`;

// Main's slot needs the bottom slot's setting, which the project seeds; the spec seeds both.
test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

/** The team's tree as main holds it, its leaves in order, and the workspace tile's tabs (a cell
 *  with no tab but its own leaf lists none). */
const layout = (page: Page) =>
  evaluateRetried(
    page,
    async ([teamKey, ws]) => {
      const { cellsOfTeam, useTileCellTabs } = await import(
        /* @vite-ignore */ "/src/shared/stores/tile-cell-tabs.ts"
      );
      const { leafWorkspaceIds } = await import(
        /* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts"
      );
      const root = window.__stores!.useViewerStore.getState().foregroundLayout[teamKey]?.root;
      const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey) as Map<
        string,
        { keys: string[] }
      >;
      return {
        leaves: leafWorkspaceIds(root ?? null) as string[],
        workspaceTabs: cells.get(ws)?.keys ?? [ws],
      };
    },
    [TEAM_KEY, CONTENT_WS] as const,
  );

test("a file tab dragged out of the workspace's tile in main to its edge takes a tile of its own @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  // The file opens as the nav opens it: main shows the workspace alone, so it joins its tile.
  const opened = await page.evaluate(
    async ([teamKey, path]) => {
      const { openFileInTiles } = await import(
        /* @vite-ignore */ "/src/features/viewer/lib/tile-key-actions.ts"
      );
      return openFileInTiles(teamKey, path) as boolean;
    },
    [TEAM_KEY, `${CONTENT_ROOT}/${STORY}`] as const,
  );
  expect(opened).toBe(true);
  await expect
    .poll(() => layout(page))
    .toEqual({ leaves: [CONTENT_WS], workspaceTabs: [CONTENT_WS, DOC] });

  // Pressed by its tab in the workspace's bar and dragged to the tile's right edge.
  const main = page.locator("[data-tile-area='main']");
  const tab = (await main
    .locator(`[data-tile-frame="${CONTENT_WS}"] [data-tile-tab="${DOC}"] [role="tab"]`)
    .first()
    .boundingBox())!;
  const body = (await main.locator(`[data-tile-body="${CONTENT_WS}"]`).first().boundingBox())!;
  await page.mouse.move(tab.x + tab.width / 2, tab.y + tab.height / 2);
  await page.mouse.down();
  const to = { x: body.x + body.width - 10, y: body.y + body.height / 2 };
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await expect(page.locator('[data-tile-drag-layer] [data-drop-zone="right"]')).toHaveAttribute(
    "data-live",
    "true",
  );
  await page.mouse.up();

  // It sticks: a tile of its own beside the workspace's, and the workspace's tabs no longer hold
  // it.
  await expect
    .poll(() => layout(page))
    .toEqual({ leaves: [CONTENT_WS, DOC], workspaceTabs: [CONTENT_WS] });
  await expect(main.locator(`[data-tile-body="${DOC}"]`)).toBeVisible();
});
