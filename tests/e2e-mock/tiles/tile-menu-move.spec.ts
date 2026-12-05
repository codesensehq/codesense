// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import {
  activeTeamKey,
  holdLayout,
  layoutRev,
  skipForemanLanding,
  writeLayout,
} from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A tile tab moved from its menu in the app, with tiles on (`?tiles=on`): right-click the notes
 * tile's tab, Move to ▸ the inbox's tile. The notes tab joins the inbox tile, its own tile closes,
 * the window commits the layout once, and the status line says where the tab went.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const STORE = "/src/shared/stores/viewer-store.ts";
const CELLS = "/src/shared/stores/tile-cell-tabs.ts";
const TABS = "/src/shared/tiling/tile-tabs.ts";
const STATUS = "/src/shared/stores/status-line-store.ts";
const TREE: SavedNode = split("row", [leaf(CONTENT_WS), leaf(NOTES), leaf(INBOX)]);

/** The team's tree as the window holds it, serialized. */
const shownTree = (page: Page) =>
  page.evaluate(
    async ([store, teamKey]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      return JSON.stringify(useViewerStore.getState().foregroundLayout[teamKey]?.root ?? null);
    },
    [STORE, TEAM_KEY] as const,
  );
const leavesOf = (tree: string) =>
  [CONTENT_WS, NOTES, INBOX].filter((key) => tree.includes(`"${key}"`));

/** The tabs of the team's tile `cell`, in order. */
const tabsOfTile = (page: Page, cell: string) =>
  page.evaluate(
    async ([cells, tabs, teamKey, cell]) => {
      const { cellsOfTeam, useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const { tabsOf } = await import(/* @vite-ignore */ tabs);
      const byCell = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
      return tabsOf(byCell, cell).keys as string[];
    },
    [CELLS, TABS, TEAM_KEY, cell] as const,
  );

/** The status line's text as shown now. */
const statusText = (page: Page) =>
  page.evaluate(async (status) => {
    const { getStatusLineState } = await import(/* @vite-ignore */ status);
    return (getStatusLineState().line?.text as string | undefined) ?? null;
  }, STATUS);

/** The app on the team's three tiles, the window holding its layout. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = window.__stores?.useViewerStore.getState();
        return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, TREE);
  await expect
    .poll(async () => leavesOf(await shownTree(page)))
    .toEqual([CONTENT_WS, NOTES, INBOX]);
}

test("a tab moved from its menu joins the tile it names, once, and says so @p1", async ({
  page,
}) => {
  await open(page);
  const rev = await layoutRev(page, TEAM_KEY);

  await page.locator(`[data-tile-body="${NOTES}"] [data-tile-tab="${NOTES}"] [role="tab"]`).click({
    button: "right",
  });
  const menu = page.getByRole("menu").first();
  // A one-tab tile's own tab splits nowhere new.
  await expect(menu.getByRole("menuitem", { name: "Split Right" })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "Move to", exact: true }).click();
  const rows = page.locator("[data-tile-move-menu]");
  await expect(rows).toBeVisible();
  // The other tiles by name (never the workspace), then a new tile on each side.
  const names = await rows.getByRole("menuitem").allTextContents();
  expect(names.filter((n) => n.startsWith("New tile"))).toHaveLength(4);
  // Its accessible name leaves out the key it shows, which `aria-keyshortcuts` announces.
  const into = rows.getByRole("menuitem", { name: /^(?!New tile)/ });
  await expect(into).toHaveCount(1);
  await expect(into).toHaveAttribute("aria-keyshortcuts", /.+/);
  await into.click();

  await expect.poll(async () => leavesOf(await shownTree(page))).toEqual([CONTENT_WS, INBOX]);
  await expect.poll(() => tabsOfTile(page, INBOX)).toContain(NOTES);
  await expect.poll(() => statusText(page)).toMatch(/^Moved .+ to [^,]+$/);
  await page.evaluate(async () => {
    const client = "/src/shared/stores/layout-store-client.ts";
    await (await import(/* @vite-ignore */ client)).flushGroupCommits();
  });
  expect(await layoutRev(page, TEAM_KEY)).toBe(rev + 1);
});
