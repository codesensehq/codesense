// SPDX-License-Identifier: MIT
import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * Opening or switching to a workspace never opens, closes or resizes the bottom pane, the right
 * pane or the left nav: they move only when the person asks. With each pane hidden, and with each
 * shown at a size the person dragged to, a workspace opened (from the store, as the list, the
 * new-workspace key and the MCP tool all do) or switched to leaves the three as they were.
 */

const TEAM_KEY = "acme/widgets:default";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => localStorage.setItem("mock.tilesRightSlot", "on"));
});

const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });

/** What the person set: both panes' state and size, and the nav's collapsed state and width. */
const layout = (page: Page) =>
  page.evaluate(
    async ([teamKey]) => {
      const s = window.__stores!.useViewerStore.getState();
      return {
        layoutMode: s.layoutMode,
        terminalVisible: s.terminalVisible,
        bottomRatio: s.terminalSplitRatio,
        rightOpen: s.rightPaneOpen,
        rightRatio: s.rightPaneRatio,
        navCollapsed: s.navCollapsed[teamKey] ?? false,
        navSetting: s.settings.sidebarWidth,
      };
    },
    [TEAM_KEY] as const,
  );
const navWidth = async (page: Page) => Math.round((await nav(page).boundingBox())?.width ?? 0);

const openWorkspace = (page: Page, id: string) =>
  page.evaluate(
    ([teamKey, id]) =>
      window.__stores!.useViewerStore.getState().openWorkspace({
        teamKey,
        workspaceId: id,
        kind: "generic",
        cwd: `/tmp/${id}`,
        focus: true,
      }),
    [TEAM_KEY, id] as const,
  );
const switchTo = (page: Page, id: string) =>
  page.evaluate(
    ([teamKey, id]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, id),
    [TEAM_KEY, id] as const,
  );
const workspaceIds = (page: Page) =>
  page.evaluate(
    (teamKey) =>
      (window.__stores!.useViewerStore.getState().workspaces[teamKey] ?? []).map((w) => w.id),
    TEAM_KEY,
  );

async function launch(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => navWidth(page), { timeout: 30_000 }).toBeGreaterThan(100);
}

const set = (page: Page, patch: Record<string, unknown>) =>
  page.evaluate((patch) => {
    const store = window.__stores!.useViewerStore;
    // The bottom pane's state goes through the toggle's own action, as ⌘\ sets it.
    if (typeof patch.layoutMode === "string")
      store.getState().setLayoutMode(patch.layoutMode as never);
    store.setState(patch);
  }, patch);

const cases = [
  ["both panes hidden", { layoutMode: "viewer", terminalVisible: false, rightPaneOpen: false }],
  [
    "both panes shown at a dragged size",
    {
      layoutMode: "shared",
      terminalVisible: true,
      rightPaneOpen: true,
      terminalSplitRatio: 0.33,
      rightPaneRatio: 0.27,
    },
  ],
] as const;

for (const [name, seed] of cases) {
  test(`opening and switching workspaces leaves the panes and the nav alone: ${name} @p0`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await launch(page);
    await set(page, seed);
    const before = await layout(page);
    const width = await navWidth(page);

    await openWorkspace(page, "ws-one");
    await openWorkspace(page, "ws-two");
    await expect.poll(async () => (await workspaceIds(page)).length).toBeGreaterThanOrEqual(2);
    const [a, b] = await workspaceIds(page);
    await switchTo(page, a);
    await switchTo(page, b);
    await switchTo(page, a);

    // Long enough for an open's late effects to land.
    await page.waitForTimeout(1500);
    expect(await layout(page)).toEqual(before);
    expect(await navWidth(page)).toBe(width);
  });
}
