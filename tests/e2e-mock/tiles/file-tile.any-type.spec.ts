// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import {
  STORES,
  TEAM_KEY,
  docKey,
  docPath,
  longMarkdown,
  openFileTiles,
  shownFrame,
  tabsOfCell,
} from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * With the tiles on, a plain open of a file of any type in the team's content (not only HTML,
 * Markdown, an image or a drawing) opens it as a tab in a tile, which shows it in its viewer.
 */

const GUIDE = docKey("guide.md");
const DATA = docKey("data/settings.json");
const SOURCE = docKey("src/main.ts");
const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "data/settings.json": '{\n  "harbour": "lighthouse"\n}\n',
  "src/main.ts": 'export const greeting = "compass rose";\n',
};

/** Opens the file at `path` the way the app's file opens do. */
const openFile = (page: Page, path: string) =>
  page.evaluate(
    async ([keys, teamKey, path]) => {
      const { openFileInTiles } = await import(/* @vite-ignore */ keys);
      return openFileInTiles(teamKey, path) as boolean;
    },
    [STORES.keys, TEAM_KEY, path] as const,
  );

test("a JSON or source file of the team's content opens as a tile tab showing the file @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(GUIDE), FILES);
  await expect(shownFrame(page, GUIDE).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });

  expect(await openFile(page, docPath("data/settings.json"))).toBe(true);
  await expect.poll(() => tabsOfCell(page, GUIDE)).toEqual({ keys: [GUIDE, DATA], active: DATA });
  await expect(shownFrame(page, GUIDE).getByText("lighthouse").first()).toBeVisible({
    timeout: 30_000,
  });

  expect(await openFile(page, docPath("src/main.ts"))).toBe(true);
  await expect
    .poll(() => tabsOfCell(page, GUIDE))
    .toEqual({ keys: [GUIDE, DATA, SOURCE], active: SOURCE });
  await expect(shownFrame(page, GUIDE).getByText("compass rose").first()).toBeVisible({
    timeout: 30_000,
  });
});
