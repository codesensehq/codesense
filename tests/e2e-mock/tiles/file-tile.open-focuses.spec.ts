// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { slotShowsInItsProject } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  cellTabs,
  docKey,
  docPath,
  focusedCell,
  longMarkdown,
  openFileTiles,
  shownFrame,
  shownTree,
  tabsOfCell,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

slotShowsInItsProject(test);

/**
 * A file already open is never copied: opening it again, as the nav, the palette and a related
 * file open it, while another tile is focused, focuses the tile holding it and shows its tab
 * there. A preview open (a single click in the nav) does the same.
 */

const GUIDE = docKey("guide.md");
const OTHER = docKey("other.md");
const PAPER = docKey("paper.md");
const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "other.md": longMarkdown("Other", "kettles", 10),
  "paper.md": longMarkdown("Paper", "ribbons", 10),
};

/** Opens the file at `path` the way the app's file opens do. */
const openFile = (page: Page, path: string, preview: boolean) =>
  page.evaluate(
    async ([keys, teamKey, path, preview]) => {
      const { openFileInTiles } = await import(/* @vite-ignore */ keys);
      return openFileInTiles(teamKey, path, undefined, { preview }) as boolean;
    },
    [STORES.keys, TEAM_KEY, path, preview] as const,
  );

/** How many times `key` is a tab in any of the team's cells. */
const copiesOf = async (page: Page, key: string) =>
  Object.values(await cellTabs(page))
    .flat()
    .filter((k) => k === key).length;

test("opening a file already open focuses its tile and shows its tab, never a second copy @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, split("row", [leaf(GUIDE), leaf(PAPER)]), FILES);
  await expect(shownFrame(page, GUIDE).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });

  // The guide's tile also holds another file, shown in front of it.
  await shownFrame(page, GUIDE).getByRole("tab", { name: "guide.md" }).click();
  await expect.poll(() => focusedCell(page)).toBe(GUIDE);
  const opened = await page.evaluate(
    async ([keys, teamKey, key]) => {
      const { openKeyInTiles } = await import(/* @vite-ignore */ keys);
      return openKeyInTiles(teamKey, key);
    },
    [STORES.keys, TEAM_KEY, OTHER] as const,
  );
  expect(opened).toBe(true);
  await expect.poll(() => tabsOfCell(page, GUIDE)).toEqual({ keys: [GUIDE, OTHER], active: OTHER });
  const tree = await shownTree(page);

  for (const preview of [false, true]) {
    // Another tile is focused.
    await shownFrame(page, PAPER).getByRole("tab", { name: "paper.md" }).click();
    await expect.poll(() => focusedCell(page)).toBe(PAPER);
    if (preview) {
      await shownFrame(page, GUIDE).getByRole("tab", { name: "other.md" }).click();
      await shownFrame(page, PAPER).getByRole("tab", { name: "paper.md" }).click();
      await expect.poll(() => tabsOfCell(page, GUIDE)).toMatchObject({ active: OTHER });
      await expect.poll(() => focusedCell(page)).toBe(PAPER);
    }

    expect(await openFile(page, docPath("guide.md"), preview)).toBe(true);

    await expect.poll(() => focusedCell(page)).toBe(GUIDE);
    await expect
      .poll(() => tabsOfCell(page, GUIDE))
      .toEqual({ keys: [GUIDE, OTHER], active: GUIDE });
    await expect(shownFrame(page, GUIDE)).toHaveAttribute("data-tile-focused", "");
    await expect(shownFrame(page, PAPER)).not.toHaveAttribute("data-tile-focused", "");
    await expect(
      shownFrame(page, GUIDE).getByRole("tab", { name: "guide.md", selected: true }),
    ).toBeVisible();
    await expect(shownFrame(page, GUIDE).getByText("Paragraph 1 about lanterns.")).toBeVisible();
    expect(await copiesOf(page, GUIDE)).toBe(1);
    expect(await tabsOfCell(page, PAPER)).toEqual({ keys: [PAPER], active: PAPER });
    expect(await shownTree(page)).toBe(tree);
  }
});
