// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { TEAM_KEY, docKey, longMarkdown, serveFiles, shownFrame } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Naming a tile group, with tiles on: a double-click on the empty part of a tile's tab bar, or its
 * ⋯ › Rename group…, edits the group's name in place; Return saves, Esc cancels, an empty name puts
 * the default back. The name shows in Move to ▸, and a minimized group's chip wears it.
 */

const A = docKey("a.md");
const B = docKey("b.md");
const FILES = {
  "a.md": longMarkdown("A", "lanterns", 3),
  "b.md": longMarkdown("B", "kettles", 3),
};

async function openTiles(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on&persist=session");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, FILES);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, split("row", [leaf(A), leaf(B)]));
  await expect(shownFrame(page, A)).toBeVisible({ timeout: 30_000 });
}

const field = (page: Page) => page.getByRole("textbox", { name: "Group name" });

/** The empty part of a tile's bar: right of its tab, left of its controls. */
const emptyBar = (page: Page, key: string) =>
  shownFrame(page, key).getByTestId("tile-tab-bar").first();

async function openRename(page: Page, key: string) {
  const bar = emptyBar(page, key);
  const box = (await bar.boundingBox())!;
  await bar.dblclick({ position: { x: box.width * 0.55, y: box.height / 2 } });
}

test("a double-click on the empty bar renames the group, and Return saves it @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openTiles(page);
  await openRename(page, A);
  await expect(field(page)).toBeFocused();
  await field(page).fill("Plans");
  await field(page).press("Enter");
  await expect(field(page)).toHaveCount(0);

  // Move to ▸ on the other tile lists it by name.
  await shownFrame(page, B)
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitem", { name: "Move to" }).hover();
  await expect(page.getByRole("menuitem", { name: "Plans" })).toBeVisible();
});

test("⋯ › Rename group… edits the name, Esc cancels, and an empty name restores the default @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openTiles(page);
  await shownFrame(page, A)
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitem", { name: "Rename group…" }).click();
  await expect(field(page)).toBeFocused();
  const initial = await field(page).inputValue();
  await field(page).fill("Scratch");
  await field(page).press("Escape");
  await expect(field(page)).toHaveCount(0);

  await openRename(page, A);
  await field(page).fill("Scratch");
  await field(page).press("Enter");
  await openRename(page, A);
  await expect(field(page)).toHaveValue("Scratch");
  await field(page).fill("");
  await field(page).press("Enter");
  await openRename(page, A);
  await expect(field(page)).toHaveValue(initial);
});
