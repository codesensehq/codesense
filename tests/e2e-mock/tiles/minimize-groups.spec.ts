// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  docKey,
  longMarkdown,
  serveFiles,
  shownFrame,
} from "./fixtures/file-tiles";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Minimize group, with tiles on: the – before a tile's × (and ⌥⇧⌘M) parks the tile in a bar under
 * the tiles, its tabs kept and the tiles beside it filling the space. A chip in the bar restores it
 * where it was; ⌥⌘U restores the newest; undo and redo walk both; the bar is back on relaunch; the
 * last tile can be minimized, and the empty state shows over the bar.
 */

const A = docKey("a.md");
const B = docKey("b.md");
const C = docKey("c.md");
const FILES = {
  "a.md": longMarkdown("A", "lanterns", 3),
  "b.md": longMarkdown("B", "kettles", 3),
  "c.md": longMarkdown("C", "ribbons", 3),
};

async function openTiles(page: Page, tree: SavedNode) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on&persist=session");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, FILES);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, tree);
  await expect(shownFrame(page, A)).toBeVisible({ timeout: 30_000 });
}

const bar = (page: Page) => page.getByTestId("minimized-tile-bar");
const chips = (page: Page) => bar(page).locator("[data-strip-item=chip]");

/** Runs a registered shortcut action (a synthetic key press reaches no shortcut listener here). */
const run = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const { findShortcutAction } = await import(
      /* @vite-ignore */ "/src/shared/lib/shortcuts/registry.ts"
    );
    await findShortcutAction(id)?.run();
  }, id);

const undo = (page: Page, redo = false) =>
  page.evaluate(
    async ([keys, teamKey, redo]) => {
      const { undoTileLayout } = await import(/* @vite-ignore */ keys);
      return undoTileLayout(teamKey, { redo }) as boolean;
    },
    [STORES.keys, TEAM_KEY, redo] as const,
  );

const minimize = (page: Page, cell: string) =>
  shownFrame(page, cell).getByRole("button", { name: "Minimize group" }).click();

test("the – parks the middle of three columns in a bar, and its chip puts it back @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B), leaf(C)]));
  await expect(bar(page)).toHaveCount(0);

  await minimize(page, B);
  await expect(shownFrame(page, B)).toHaveCount(0);
  await expect(bar(page)).toBeVisible();
  await expect(chips(page)).toHaveCount(1);
  // Siblings fill the space, and the group's tab is kept.
  const width = (await shownFrame(page, A).boundingBox())!.width;
  expect(width).toBeGreaterThan(600);
  const chip = bar(page).getByRole("button", { name: /, minimized\. Click to restore it$/ });
  await expect(chip).toBeVisible();
  expect((await bar(page).boundingBox())!.height).toBe(32);

  await chip.click();
  await expect(shownFrame(page, B)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  // Back between its neighbours.
  const [a, b, c] = await Promise.all([A, B, C].map((k) => shownFrame(page, k).boundingBox()));
  expect(a!.x).toBeLessThan(b!.x);
  expect(b!.x).toBeLessThan(c!.x);
});

test("⌥⌘U restores the newest, and undo and redo each take one step @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B), leaf(C)]));
  await minimize(page, B);
  await minimize(page, C);
  await expect(chips(page)).toHaveCount(2);

  await run(page, "viewer.restore-minimized-tile");
  await expect(shownFrame(page, C)).toBeVisible();
  await expect(chips(page)).toHaveCount(1);

  // Undo the restore: C is parked again; undo the minimize of C: it is on screen, and B waits.
  expect(await undo(page)).toBe(true);
  await expect(shownFrame(page, C)).toHaveCount(0);
  await expect(chips(page)).toHaveCount(2);
  expect(await undo(page)).toBe(true);
  await expect(shownFrame(page, C)).toBeVisible();
  await expect(chips(page)).toHaveCount(1);
  expect(await undo(page)).toBe(true);
  await expect(shownFrame(page, B)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  expect(await undo(page, true)).toBe(true);
  await expect(shownFrame(page, B)).toHaveCount(0);
  await expect(chips(page)).toHaveCount(1);
});

test("the bar is back after a relaunch @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B)]));
  await minimize(page, B);
  await expect(chips(page)).toHaveCount(1);
  const name = await chips(page).getAttribute("data-strip-label");

  // Let the save land, then relaunch reading it.
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, FILES);
  await expect(shownFrame(page, A)).toBeVisible({ timeout: 30_000 });
  await expect(chips(page)).toHaveCount(1, { timeout: 30_000 });
  await expect(shownFrame(page, B)).toHaveCount(0);
  await expect(chips(page)).toHaveAttribute("data-strip-label", name!);
});

test("the last tile can be minimized: the empty state shows over the bar @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openTiles(page, leaf(A));
  await minimize(page, A);
  await expect(shownFrame(page, A)).toHaveCount(0);
  await expect(chips(page)).toHaveCount(1);
  await chips(page).getByRole("button").first().click();
  await expect(shownFrame(page, A)).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("the chip's × closes the group @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B)]));
  await minimize(page, B);
  await expect(chips(page)).toHaveCount(1);
  await chips(page).hover();
  await chips(page).locator("button[title^='Close ']").click({ force: true });
  await expect(bar(page)).toHaveCount(0);
  await expect(shownFrame(page, B)).toHaveCount(0);
});
