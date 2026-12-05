// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { installAgentListPane, routeAgentListKit } from "../agent-list-support";
import { skipForemanLanding } from "./fixtures/app-layout";

/**
 * The left nav's Agents section: Agent management and Live agents, two lists. Live is the built-in
 * agent-list pane, mounted in the nav like the dock mounts it. A Live row goes to its session's tab
 * where it is, and opens no dock, bottom pane or terminal; the pane's own header opens the finished
 * runs. Runs with the bottom slot on, on both slot projects.
 */
const PANE_SOURCE = "src/features/shell/slots/__fixtures__/agent-list-pane.html";

const TEAM_KEY = "acme/widgets:default";
const AGENT = "sess-notify-spec";
const HANDLE = "BUG-151#spec";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("mock.tilesBottomSlot", "on"));
  await routeAgentListKit(page);
  await installAgentListPane(page, PANE_SOURCE, "agent-list");
});
test.beforeEach(({ page }) => skipForemanLanding(page));

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

const activeWorkspace = (page: Page) =>
  page.evaluate(
    (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team],
    TEAM_KEY,
  );

/** Where the session's tab is: its workspace, and whether it is that workspace's selected tab. */
const agentTab = (page: Page) =>
  page.evaluate(
    async ([team, sid]) => {
      const m = await import("/src/shared/stores/viewer-store.ts");
      const s = m.useViewerStore.getState();
      const at = m.findTabLocationBySessionId(m.selectTerminalTabIndex(s), sid);
      if (!at || at.teamKey !== team) return null;
      return {
        workspaceId: at.workspaceId,
        selected: m.selectActiveTerminalTab(s, team, at.workspaceId) === sid,
      };
    },
    [TEAM_KEY, AGENT] as const,
  );

/** What a click must leave alone: the terminals' count, the slot bindings and the dock. */
const untouched = (page: Page) =>
  page.evaluate(async () => {
    const m = await import("/src/shared/stores/viewer-store.ts");
    const { useSlotAreas } = await import("/src/features/shell/slots/slot-areas.ts");
    const index = m.selectTerminalTabIndex(m.useViewerStore.getState());
    let tabs = 0;
    for (const team of Object.values(index))
      for (const ws of Object.values(team)) tabs += (ws as unknown[]).length;
    return { tabs, bindings: useSlotAreas.getState().bindings };
  });

async function openLive(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(async () => {
    const records = await import("/src/shared/stores/named-workspaces.ts");
    records.setNamedWorkspacesPersistence({
      list: async () => [],
      put: async () => {},
      delete: async () => {},
    });
    const { openLiveAgents } = await import("/src/features/workspaces-nav/lib/agents-nav-tab.ts");
    openLiveAgents();
  });
  await expect(page.getByTestId("live-agents")).toBeVisible();
}

test("the Agents section has two tabs, each its own list, and the badge counts who needs you @p0", async ({
  page,
}) => {
  await openLive(page);
  const tabs = page.getByRole("tablist", { name: "Agents" });
  await expect(tabs.getByRole("tab", { name: /^Agent management/ })).toBeVisible();
  await expect(tabs.getByRole("tab", { name: /^Live agents, \d+ need you$/ })).toBeVisible();
  await tabs.getByRole("tab", { name: /^Agent management/ }).click();
  await expect(page.getByTestId("nav-agents-view")).toBeVisible();
  await expect(page.getByTestId("live-agents")).toBeHidden();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("live-agents")).toBeVisible();
  await expect(page.getByTestId("nav-agents-view")).toBeHidden();
});

const paneRow = (page: Page) =>
  page
    .getByTestId("live-agents")
    .frameLocator("iframe")
    .locator(`.al-row[data-handle="${HANDLE}"]`);

test("Live is the built-in agent-list pane, in one iframe, with the rows as workspace cards @p0", async ({
  page,
}) => {
  await openLive(page);
  const live = page.getByTestId("live-agents");
  // The pane is its own page: the first paint waits for its frame to load.
  await expect(paneRow(page)).toBeVisible({ timeout: 20_000 });
  await expect(live.locator("iframe")).toHaveCount(1);
  const pane = live.frameLocator("iframe");
  await expect(pane.locator(".al-ws-card").first()).toBeVisible({ timeout: 20_000 });
  // Its own header carries the title, the arrangement and the run history.
  await expect(pane.getByRole("button", { name: "Run history" })).toBeVisible();
});

test("a Live row goes to its session's tab and opens nothing else @p0", async ({ page }) => {
  await openLive(page);
  // The session's tab is put in workspace B, then A is shown, so the click has somewhere to go.
  const b = await page.evaluate(
    async ([team, sid]) => {
      const app = await import("/src/features/viewer/lib/named-workspaces-app.ts");
      const store = window.__stores!.useViewerStore;
      const b = (await app.newNamedWorkspace(team, { name: "Bravo" }))!;
      await store.getState().adoptTerminalSession(team, sid, b);
      await app.newNamedWorkspace(team, { name: "Alpha" });
      return b;
    },
    [TEAM_KEY, AGENT] as const,
  );
  await expect.poll(() => activeWorkspace(page)).not.toBe(b);
  const before = await untouched(page);
  const docks = await page.getByTestId("agents-dock").count();
  await paneRow(page).locator(".al-main").click();
  await expect.poll(() => activeWorkspace(page)).toBe(b);
  await expect.poll(() => agentTab(page)).toEqual({ workspaceId: b, selected: true });
  expect(await untouched(page)).toEqual(before);
  // The click opens no dock of its own: whatever dock was there is all there is.
  await expect(page.getByTestId("agents-dock")).toHaveCount(docks);
  await expect(page.locator("[data-bottom-slot='true']").first()).toBeVisible();
  await expect(page.locator("[data-tile-blank], [data-testid='blank-pane']")).toHaveCount(0);
});

test("the pane's run history button opens the finished runs and back @p1", async ({ page }) => {
  await openLive(page);
  const pane = page.getByTestId("live-agents").frameLocator("iframe");
  await expect(paneRow(page)).toBeVisible({ timeout: 20_000 });
  await pane.getByRole("button", { name: "Run history" }).click();
  const back = pane.getByRole("button", { name: "Back to agents" });
  await expect(back).toHaveAttribute("aria-pressed", "true");
  await back.click();
  await expect(pane.getByRole("button", { name: "Run history" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(paneRow(page)).toBeVisible({ timeout: 20_000 });
});

test("with the bottom slot on, there is no Agents column or toggle; the Agents control reveals Live @p0", async ({
  page,
}) => {
  await openLive(page);
  await expect(page.getByTestId("terminal-section")).toHaveAttribute("data-bottom-slot", "true");
  await expect(page.getByTestId("agents-dock")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Agents, / })).toHaveCount(0);
  // The reveal paths open Live in the nav, not a dock.
  await page.evaluate(async () => {
    const { openAgentManagement } =
      await import("/src/features/workspaces-nav/lib/agents-nav-tab.ts");
    openAgentManagement();
  });
  await expect(page.getByTestId("live-agents")).toBeHidden();
  await page.evaluate(async () => {
    const { revealSlot } = await import("/src/features/shell/slots/reveal-slot.ts");
    revealSlot("dock", { focus: false });
  });
  await expect(page.getByTestId("live-agents")).toBeVisible();
  await expect(page.getByTestId("agents-dock")).toHaveCount(0);
});
