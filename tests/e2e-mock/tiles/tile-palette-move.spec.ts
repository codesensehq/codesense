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
 * The tab menu's moves from the command palette, with tiles on (`?tiles=on`). With the notes tile
 * focused, ⌘⇧P, Move Tab to… opens the notes tab's own menu under it, and its Move to ▸ puts the
 * tab in the inbox's tile. Then, with the palette opened over that tile, Split Tab Right takes its
 * shown tab, notes, back off into a new tile right of it. Each move commits the layout once and
 * says where the tab went in the drag's words.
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
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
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

/** Opens the command palette from the keyboard, as a person does, and runs the command `name`. */
async function runFromPalette(page: Page, name: string) {
  await page.keyboard.press("ControlOrMeta+Shift+P");
  const search = page.getByRole("combobox", { name: /run an action/ });
  await expect(search).toBeFocused();
  await search.fill(name);
  await page.getByRole("option", { name: new RegExp(`^${name}`) }).click();
  await expect(search).toBeHidden();
}

/** The window's commits so far, flushed, as the layout's rev. */
async function flushedRev(page: Page) {
  await page.evaluate(async () => {
    const client = "/src/shared/stores/layout-store-client.ts";
    await (await import(/* @vite-ignore */ client)).flushGroupCommits();
  });
  return layoutRev(page, TEAM_KEY);
}

test("the palette moves the acting tile's tab: Move Tab to… and Split Tab Right @p1", async ({
  page,
}) => {
  await open(page);
  const rev = await layoutRev(page, TEAM_KEY);
  const notesTab = page.locator(
    `[data-tile-body="${NOTES}"] [data-tile-tab="${NOTES}"] [role="tab"]`,
  );

  // Focus is on the notes tile when the palette opens: Move Tab to… opens its tab's own menu.
  await notesTab.click();
  await runFromPalette(page, "Move Tab to…");
  const menu = page.locator(`[data-tile-tab-menu="${NOTES}"]`);
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page
    .locator("[data-tile-move-menu]")
    .getByRole("menuitem", { name: /^(?!New tile)/ })
    .click();

  await expect.poll(async () => leavesOf(await shownTree(page))).toEqual([CONTENT_WS, INBOX]);
  await expect.poll(() => tabsOfTile(page, INBOX)).toEqual([INBOX, NOTES]);
  await expect.poll(() => statusText(page)).toMatch(/^Moved .+ to [^,]+$/);
  expect(await flushedRev(page)).toBe(rev + 1);

  // The inbox tile, showing notes, was focused last: Split Tab Right takes notes off it.
  await runFromPalette(page, "Split Tab Right");
  await expect.poll(async () => leavesOf(await shownTree(page))).toHaveLength(3);
  // Right of the inbox's tile.
  const tree = await shownTree(page);
  expect(tree.indexOf(`"${INBOX}"`)).toBeLessThan(tree.indexOf(`"${NOTES}"`));
  await expect.poll(() => tabsOfTile(page, INBOX)).toEqual([INBOX]);
  await expect.poll(() => statusText(page)).toMatch(/^Moved .+ to .+, right$/);
  expect(await flushedRev(page)).toBe(rev + 2);
});
