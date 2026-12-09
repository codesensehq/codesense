// SPDX-License-Identifier: MIT
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * The left nav's Workspaces list from the keyboard and a screen reader, with tiles on
 * (`?tiles=on`): the tree is one Tab stop (roving tabindex) on the showing workspace's row, the
 * arrows walk its rows, each row is named with its state and, when open, its jump key, Enter on a
 * row shows its workspace, and the list passes axe.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";

async function openList(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

/** Tab to the next control: WebKit, like Safari, needs ⌥ for buttons. */
const tabKey = (browserName: string) => (browserName === "webkit" ? "Alt+Tab" : "Tab");

const active = (page: Page) =>
  page.evaluate(
    (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team] ?? null,
    TEAM_KEY,
  );

/** The workspace row holding focus, if a row's own button has it. */
const focusedRow = (page: Page) =>
  page.evaluate(
    () =>
      document.activeElement
        ?.closest("[data-tree-nav]")
        ?.closest("[data-workspace-row]")
        ?.getAttribute("data-workspace-row") ?? null,
  );

const listed = (violations: Array<{ id: string; nodes: Array<{ target: unknown }> }>) =>
  violations.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(" | ")}`);

test("the tree is one Tab stop, its rows are named and walk with the arrows, Enter shows one @p0", async ({
  page,
  browserName,
}) => {
  const list = await openList(page);
  const tree = list.getByRole("tree", { name: "Workspaces" });
  const rows = tree.locator("[data-workspace-row] [data-tree-nav]");
  await expect.poll(() => rows.count()).toBeGreaterThan(2);

  // One row button is in the tab order: the showing workspace's.
  const stops = () =>
    tree
      .locator("[data-tree-nav]")
      .evaluateAll((els) => els.filter((el) => (el as HTMLElement).tabIndex === 0).length);
  expect(await stops()).toBe(1);
  const current = tree.locator('[data-tree-nav][aria-current="page"]');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute("tabindex", "0");

  // Each row is named: its name, open or closed, and an open one's jump key.
  const names = await tree
    .getByRole("treeitem")
    .evaluateAll((els) =>
      els
        .filter((el) => el.querySelector(":scope > [data-workspace-row]"))
        .map((el) => el.getAttribute("aria-label") ?? ""),
    );
  expect(names.length).toBeGreaterThan(2);
  for (const name of names) expect(name).toMatch(/^.+, (open|closed)(, |$)/);
  expect(names.some((name) => /, open, .*(⌘|Ctrl\+)\d/.test(name))).toBe(true);

  // ↓ walks to the next row and takes the Tab stop with it; Tab then leaves the rows.
  await current.focus();
  const from = await focusedRow(page);
  await page.keyboard.press("ArrowDown");
  const next = await focusedRow(page);
  expect(next).not.toBeNull();
  expect(next).not.toBe(from);
  expect(await stops()).toBe(1);
  await page.keyboard.press(tabKey(browserName));
  expect(await focusedRow(page)).toBeNull();

  // Enter on a row shows its workspace.
  const targetId = await tree
    .locator('[data-workspace-row][data-state="open"]')
    .filter({ hasNot: page.locator('[aria-current="page"]') })
    .first()
    .getAttribute("data-workspace-row");
  // Held by its id: the filter above stops matching it once it is the current page.
  const target = tree.locator(`[data-workspace-row="${targetId}"]`);
  await target.locator("[data-tree-nav]").focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => active(page)).toBe(targetId);
  await expect(target.locator("[data-tree-nav]")).toHaveAttribute("aria-current", "page");

  const axe = await new AxeBuilder({ page })
    .include('[data-testid="workspaces-list"]')
    .withTags(["wcag2a", "wcag2aa"])
    .analyze();
  expect(listed(axe.violations)).toEqual([]);
});
