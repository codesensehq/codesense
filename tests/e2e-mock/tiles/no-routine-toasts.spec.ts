// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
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
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * With tiles on, the routine moves (opening a file tile, switching to another tile group,
 * dragging a tab into another group, closing a tile group) show no toast. Errors and refusals
 * still do; this spec only watches the routine path.
 */

const A = docKey("a.md");
const B = docKey("b.md");
const C = docKey("c.md");
const D = docKey("d.md");
const FILES = {
  "a.md": longMarkdown("A", "lanterns", 6),
  "b.md": longMarkdown("B", "kettles", 6),
  "c.md": longMarkdown("C", "ribbons", 6),
  "d.md": longMarkdown("D", "buttons", 6),
};

/** Opens the file at `path` the way the app's file opens do. */
const openFile = (page: Page, path: string) =>
  page.evaluate(
    async ([keys, teamKey, path]) => {
      const { openFileInTiles } = await import(/* @vite-ignore */ keys);
      return openFileInTiles(teamKey, path, undefined, { preview: false }) as boolean;
    },
    [STORES.keys, TEAM_KEY, path] as const,
  );

const toasts = (page: Page) => page.locator("[data-sonner-toast]");

/** Waits a beat after a move, then asserts no toast appeared. */
async function expectNoToast(page: Page) {
  await page.waitForTimeout(700);
  await expect(toasts(page)).toHaveCount(0);
}

test("open, switch, drag and close show no toast @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await openFileTiles(page, split("row", [leaf(A), leaf(B)]), FILES);
  await expect(shownFrame(page, A).getByText("Paragraph 1 about lanterns.")).toBeVisible({
    timeout: 30_000,
  });
  await expect(toasts(page)).toHaveCount(0);

  // Open a file tile into the first group, then another into the second.
  await openFile(page, docPath("c.md"));
  await expect.poll(async () => (await tabsOfCell(page, A)).keys).toContain(C);
  await expectNoToast(page);
  await shownFrame(page, B).getByText("Paragraph 1 about kettles.").click();
  await openFile(page, docPath("d.md"));
  await expect.poll(async () => (await tabsOfCell(page, B)).keys).toContain(D);
  await expectNoToast(page);

  // Switch group.
  await shownFrame(page, A).getByRole("tab", { name: "a.md" }).click();
  await expectNoToast(page);

  // Drag a tab out of the first group to the second's right edge: it makes a group of its own.
  const tab = (await shownFrame(page, A).locator(`[data-tile-tab="${C}"]`).boundingBox())!;
  const body = (await page.locator(`[data-tile-body="${B}"]`).first().boundingBox())!;
  await page.mouse.move(tab.x + 20, tab.y + tab.height / 2);
  await page.mouse.down();
  await page.mouse.move(body.x + body.width - 10, body.y + body.height / 2, { steps: 10 });
  await expect(page.locator('[data-tile-drag-layer] [data-drop-zone="right"]')).toHaveAttribute(
    "data-live",
    "true",
  );
  await page.mouse.up();
  await expect(shownFrame(page, C)).toBeVisible();
  expect((await tabsOfCell(page, A)).keys).not.toContain(C);
  await expectNoToast(page);

  // Close a group.
  await shownFrame(page, B).getByRole("button", { name: "Close tile group" }).click();
  await expectNoToast(page);
});
