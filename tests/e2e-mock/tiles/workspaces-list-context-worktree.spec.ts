// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * The left nav's Workspaces list with workspaces on context-repo worktrees (`?ctx=1`: three, each
 * with its coordinator running). Every such worktree's folder ends in `<team>/content`, so each
 * row reads its worktree's name, not the folder's. With one of them focused, each still lists
 * under its own name with its coordinator under it, and a workspace with nothing in it opens to
 * no "No tiles" line.
 */

const TEAM_KEY = "acme/widgets:default";
const WORKTREES = [
  { id: "cw_alpha_ctx", name: "alpha-ctx", agent: "alpha-coordinator" },
  { id: "cw_beta_ctx", name: "beta-ctx", agent: "beta-coordinator" },
  { id: "cw_gamma_ctx", name: "gamma-ctx", agent: "gamma-coordinator" },
] as const;

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

async function openList(page: Page) {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto("/?agents=team&ctx=1&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

test("context-worktree workspaces list by worktree name, each with its agent, whichever is focused @p1", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const list = await openList(page);
  // Focus one of them, as a person landing in a coordinator's worktree does.
  await page.evaluate(
    ([teamKey, id]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, id),
    [TEAM_KEY, WORKTREES[2].id] as const,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
        TEAM_KEY,
      ),
    )
    .toBe(WORKTREES[2].id);

  for (const w of WORKTREES) {
    const row = list.locator(`[data-workspace-row='${w.id}']`);
    await expect(row).toBeVisible();
    await expect(row.locator("[data-tree-nav]")).toHaveText(w.name);
  }
  // No row reads as the worktree's folder.
  await expect(list.locator("[data-tree-nav]", { hasText: /^content/ })).toHaveCount(1);

  for (const w of WORKTREES) {
    const item = list.locator("[role=treeitem]").filter({
      has: page.locator(`[data-workspace-row='${w.id}']`),
    });
    const show = item.getByRole("button", { name: `Show ${w.name}'s tiles` });
    if (await show.isVisible()) await show.click();
    await expect(item.locator("[data-agent-row]", { hasText: w.agent })).toBeVisible();
  }

  // A workspace with nothing in it opens to nothing: no "No tiles" line under any row.
  for (const show of await list.getByRole("button", { name: /^Show .*'s tiles$/ }).all())
    if (await show.isVisible()) await show.click();
  await page.waitForTimeout(500);
  await expect(list.getByText("No tiles", { exact: true })).toHaveCount(0);
});
