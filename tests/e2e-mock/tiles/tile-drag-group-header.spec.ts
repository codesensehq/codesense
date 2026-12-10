// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, longMarkdown, openFileTiles, shownFrame, shownTree } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A tile group's header is its drag handle, with tiles on: its grip says so, and the group pressed
 * on its header and dropped on another group's right edge moves there whole, as the tab bar's
 * empty part moves it. The drop is one layout step: one Undo puts the group back.
 */

const A = docKey("a.md");
const B = docKey("b.md");
const C = docKey("c.md");
const FILES = {
  "a.md": longMarkdown("A", "lanterns", 3),
  "b.md": longMarkdown("B", "kettles", 3),
  "c.md": longMarkdown("C", "teapots", 3),
};
// Three groups, so B's right edge is not the window's (a drop there pins a one-tab tile).
const TREE = split("row", [leaf(A), leaf(B), leaf(C)]);

/** The tree's leaves, left to right. */
const order = async (page: Page) => {
  const tree = await shownTree(page);
  return [A, B, C].sort((x, y) => tree.indexOf(`"${x}"`) - tree.indexOf(`"${y}"`));
};

const headerOf = (page: Page, cell: string) =>
  shownFrame(page, cell).getByTestId("tile-group-header");

async function dragHeaderToRightEdge(page: Page, from: string, onto: string) {
  const grip = headerOf(page, from).getByRole("img", { name: "Drag to move this group" });
  await expect(grip).toBeVisible();
  const at = (await grip.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  const body = (await page.locator(`[data-tile-body="${onto}"]`).first().boundingBox())!;
  await page.mouse.move(body.x + body.width - 6, body.y + body.height / 2, { steps: 12 });
  await page.mouse.up();
}

test("a group dragged by its header to another group's right edge moves there, and one Undo puts it back @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, TREE, FILES);
  await expect(shownFrame(page, A)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => order(page)).toEqual([A, B, C]);

  await dragHeaderToRightEdge(page, A, B);
  await expect.poll(() => order(page)).toEqual([B, A, C]);

  await page.getByTestId("status-line").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => order(page)).toEqual([A, B, C]);
});

test("a press on the header's name that never moves is a click: a double-click still renames @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, TREE, FILES);
  await expect(shownFrame(page, A)).toBeVisible({ timeout: 30_000 });
  await headerOf(page, A).getByTestId("tile-group-header-name").dblclick();
  const field = page.getByRole("textbox", { name: "Group name" });
  await expect(field).toBeFocused();
  await field.press("Escape");
  await expect.poll(() => order(page)).toEqual([A, B, C]);
});
