// SPDX-License-Identifier: MIT
import { devices, expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  docKey,
  focusedCell,
  openFileTiles,
  shownFrame,
  tabsOfCell,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * ⌘[ and ⌘] with keyboard focus in a tile group step its tabs, as ⇧⌘[ and ⇧⌘] do, wrapping at
 * the ends; anywhere else (the team nav) they stay Back and Forward. A code editor in a tile
 * keeps them for outdent and indent, and its tab stays.
 */

// The bracket keys are ⌘ only, on macOS: both engines run as a Mac's.
test.use({ userAgent: devices["Desktop Safari"].userAgent });

const A = docKey("alpha.md");
const B = docKey("beta.md");
const C = docKey("gamma.md");
const SIDE = docKey("side.md");
const OTHER_TEAM = "acme/widgets:default";
const FILES = {
  "alpha.md": "# Alpha\n\nlist\n",
  "beta.md": "# Beta\n\nSecond file.\n",
  "gamma.md": "# Gamma\n\nThird file.\n",
  "side.md": "# Side\n\nThe other tile.\n",
};

/** The docs team with two tiles: `A` holding `A`, `B` and `C` as tabs, `A` shown, and `SIDE`. */
async function openGroup(page: Page) {
  await openFileTiles(page, split("row", [leaf(A), leaf(SIDE)]), FILES);
  await page.evaluate(
    async ([path, teamKey, cell, keys]) => {
      const { useTileCellTabs } = await import(/* @vite-ignore */ path);
      type Tabs = { keys: string[]; active: string };
      useTileCellTabs
        .getState()
        .update(teamKey, (byCell: Map<string, Tabs>) =>
          new Map(byCell).set(cell, { keys, active: cell }),
        );
    },
    [STORES.cells, TEAM_KEY, A, [A, B, C]] as const,
  );
  await expect(shownFrame(page, A).getByRole("tab", { name: "gamma.md" })).toBeVisible();
}

/** Puts the other open team on the Back list, so a Back that runs goes there. */
async function seedBack(page: Page) {
  const opened = await page.evaluate((teamKey) => {
    const viewer = window.__stores!.useViewerStore.getState();
    viewer.setContextHistory({ back: [{ teamKey, workspaceId: null }], forward: [] });
    return viewer.openedTeams;
  }, OTHER_TEAM);
  expect(opened).toContain(OTHER_TEAM);
}

const shown = async (page: Page) => (await tabsOfCell(page, A)).active;

test("⌘] and ⌘[ in a tile group step its tabs, wrapping, and never run Back @p0", async ({
  page,
}) => {
  await openGroup(page);
  await seedBack(page);
  await shownFrame(page, A).getByRole("tab", { name: "alpha.md" }).click();
  await expect.poll(() => focusedCell(page)).toBe(A);

  await page.keyboard.press("Meta+BracketRight");
  await expect.poll(() => shown(page)).toBe(B);
  await page.keyboard.press("Meta+BracketRight");
  await expect.poll(() => shown(page)).toBe(C);
  // Wraps at the end and at the start, as ⇧⌘] and ⇧⌘[ do.
  await page.keyboard.press("Meta+BracketRight");
  await expect.poll(() => shown(page)).toBe(A);
  await page.keyboard.press("Meta+BracketLeft");
  await expect.poll(() => shown(page)).toBe(C);
  await page.keyboard.press("Meta+BracketLeft");
  await expect.poll(() => shown(page)).toBe(B);

  // Back never ran: the team is the same and its Back list still holds the other team.
  expect(await activeTeamKey(page)).toBe(TEAM_KEY);
  expect(
    await page.evaluate(() => window.__stores!.useViewerStore.getState().contextHistory.back),
  ).toEqual([{ teamKey: OTHER_TEAM, workspaceId: null }]);
});

test("⌘[ with focus in the team nav is Back @p0", async ({ page }) => {
  await openGroup(page);
  await seedBack(page);
  const nav = page.getByRole("navigation", { name: "Team" });
  await expect(nav).toBeVisible();
  const stop = nav.getByRole("radio", { name: "Context" });
  await stop.focus();
  await expect(stop).toBeFocused();

  await page.keyboard.press("Meta+BracketLeft");
  await expect.poll(() => activeTeamKey(page)).toBe(OTHER_TEAM);
});

test("⌘] and ⌘[ in a code editor in a tile indent and outdent, and the tab stays @p0", async ({
  page,
}) => {
  await openGroup(page);
  await seedBack(page);
  await shownFrame(page, A).getByRole("radio", { name: "Source" }).click();
  const editor = page.locator(`[data-tile-body="${A}"] .cm-content`);
  await expect(editor).toContainText("list");
  await editor.getByText("list", { exact: true }).click();
  const line = editor.locator(".cm-line", { hasText: "list" });

  await page.keyboard.press("Meta+BracketRight");
  await expect.poll(async () => /^\s+list/.test((await line.textContent()) ?? "")).toBe(true);
  expect(await shown(page)).toBe(A);

  await page.keyboard.press("Meta+BracketLeft");
  await expect.poll(async () => (await line.textContent()) ?? "").toBe("list");
  expect(await shown(page)).toBe(A);
  expect(await activeTeamKey(page)).toBe(TEAM_KEY);
});
