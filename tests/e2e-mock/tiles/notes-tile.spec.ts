// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Notes is a tile (`?tiles=on`): + New tab lists it beside Inbox, it joins the tile as a tab, and
 * the tab's menu splits it away from the Inbox, stacked. The layout is kept across a reload.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const STORE = "/src/shared/stores/viewer-store.ts";
const TREE: SavedNode = split("row", [leaf(CONTENT_WS), leaf(INBOX)]);

/** The team's tree as the window holds it. */
const shownTree = (page: Page) =>
  page.evaluate(
    async ([store, teamKey]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      return JSON.stringify(useViewerStore.getState().foregroundLayout[teamKey]?.root ?? null);
    },
    [STORE, TEAM_KEY] as const,
  );

/** Whether the notes tile and the inbox tile share one column of the tree, one above the other. */
const stacked = (tree: string) => {
  const root = JSON.parse(tree) as SavedNode | null;
  const find = (node: SavedNode | null): boolean =>
    node?.kind === "split" &&
    ((node.axis === "column" &&
      node.children
        .map((c) => (c.kind === "leaf" ? c.id : ""))
        .sort()
        .join() === [INBOX, NOTES].sort().join()) ||
      node.children.some(find));
  return find(root);
};

const tile = (page: Page, key: string) => page.locator(`[data-tile-body="${key}"]`).first();

test("Notes opens from + New tab, splits from the Inbox by the tab's menu, and the layout survives a reload @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on&persist=session");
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
  await expect(tile(page, INBOX)).toBeVisible();

  // + New tab lists Notes beside Inbox, and a pick opens it as a tab of this tile.
  await tile(page, INBOX).getByRole("button", { name: "New tab", exact: true }).first().click();
  const rows = page.locator("[data-new-tab-row]");
  await expect(page.locator('[data-new-tab-row="Inbox"]')).toBeVisible();
  await expect(rows.filter({ hasText: /^Notes$/ })).toHaveCount(1);
  await page.locator('[data-new-tab-row="Notes"]').click();
  const notesTab = page.locator(`[data-tile-tab="${NOTES}"] [role="tab"]:visible`);
  await expect(notesTab).toBeVisible();
  expect(stacked(await shownTree(page))).toBe(false);

  // The tab's ⋯ splits it down: Notes over Inbox, in their own tiles.
  await notesTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Down" }).click();
  await expect.poll(async () => stacked(await shownTree(page))).toBe(true);
  await expect(tile(page, NOTES)).toBeVisible();
  await expect(tile(page, INBOX)).toBeVisible();

  // The layout is saved, so a reload brings the same stack back.
  await page.evaluate(async () => {
    const client = "/src/shared/stores/layout-store-client.ts";
    await (await import(/* @vite-ignore */ client)).flushGroupCommits();
  });
  await page.reload();
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect.poll(async () => stacked(await shownTree(page))).toBe(true);
  await expect(tile(page, NOTES)).toBeVisible();
  await expect(tile(page, INBOX)).toBeVisible();
});

test.describe("the right-edge Notes button, with the right area a slot", () => {
  test.beforeEach(({ page }) =>
    page.addInitScript(() => localStorage.setItem("mock.tilesBottomSlot", "on")),
  );

  test("opens Notes as a tile in the right area, shows where it is, and closes it @p0", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.goto("/?agents=team&tiles=on");
    await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
    const column = page.getByTestId("right-slot-column");
    const button = page.getByRole("button", { name: "Notes, open in right area" });
    // No bar. Folded, the right area draws no rail; its edge opens it, with the Notes button.
    await expect(page.locator("[data-right-bar], [data-right-bar-toggle]")).toHaveCount(0);
    await expect(button).toHaveCount(0);
    await page.getByRole("button", { name: /^Expand right area/ }).click();
    await expect(button).toHaveAttribute("data-notes-state", "closed");

    // Show a workspace in the right area, then the button opens Notes there.
    await column.getByRole("button", { name: /^Right pane: / }).click();
    await page
      .getByRole("listbox")
      .locator("[role=option]:not([aria-disabled=true])")
      .first()
      .click();
    await expect(column.locator("[data-tile-host]").first()).toBeVisible();
    await button.click();
    await expect(column.locator(`[data-tile-tab="${NOTES}"]:visible`)).toHaveCount(1);
    await expect(button).toHaveAttribute("data-notes-state", "focused");

    // Focus elsewhere: the dot says it is open, and a press focuses it rather than closing it.
    await page.getByTestId("terminal-section").click({ position: { x: 400, y: 150 }, force: true });
    await expect(button).toHaveAttribute("data-notes-state", "elsewhere");
    await button.click();
    await expect(button).toHaveAttribute("data-notes-state", "focused");

    // A press while it is the focused tile closes it.
    await button.click();
    await expect(button).toHaveAttribute("data-notes-state", "closed");
    await expect(column.locator(`[data-tile-tab="${NOTES}"]:visible`)).toHaveCount(0);
  });
});
