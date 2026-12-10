// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "../../support/quarantine-playwright";

import { skipForemanLanding } from "./fixtures/app-layout";
import { startMockAgent } from "./fixtures/mock-agent";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An agent's "N running" in the Agents list, with tiles on (`?tiles=on`) and the terminal column
 * hidden, where the bottom agents list can't show: the click opens the Agents tab on that agent's
 * Running view, its definition selected, rather than only its Overview. With tiles on the list shows
 * the open context repo's agents, so it runs in the `?agents=repos` world, where Triage lives in
 * the fixture repo `acme/widgets`, and opens that repo from the org switcher.
 */

const TRIAGE = "acme/backend/triage";
/** The context repo that holds Triage in the `?agents=repos` world. */
const REPO = "acme/widgets";

async function openAgentsTab(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?scenario=onboarded&repos=edge&agents=repos&tiles=on");
  // Hide the terminal column once the saved layout has loaded, so the load can't show it again.
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stores?.useViewerStore.getState();
          return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
        }),
      { timeout: 60_000 },
    )
    .toBe(true);
  await page.evaluate(() => window.__stores!.useViewerStore.setState({ terminalVisible: false }));
  // The menu can swallow the first click while the app is still booting: retry the opening.
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId("identity-menu-agents")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId("identity-menu-agents").click();
  await expect(page.getByTestId("agents-tab")).toBeVisible();
  // Triage's repo becomes the open one, picked as a person would.
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId(`org-switcher-row-${REPO}`)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId(`org-switcher-row-${REPO}`).click();
  await expect
    .poll(() => page.evaluate(() => window.__stores!.useOrgStore.getState().activeOrgSlug))
    .toBe(REPO);
  // The list is the nav's Agents view, on its Agent management tab; the nav opens on Workspaces,
  // and its Agents view on Live agents.
  await page.getByRole("radio", { name: /^Agents/ }).click();
  await page.getByRole("tab", { name: "Agent management" }).click();
}

test("N running opens the agent's Running view when the agents list can't show @p0", async ({
  page,
}) => {
  await openAgentsTab(page);
  const triage = page.locator(`[data-testid="agent-row"][data-agent-key="${TRIAGE}"]:visible`);
  await expect(triage).toBeVisible();
  // The world already runs Triage; one more starts, and the row counts it.
  const running = triage.getByTestId("agent-running");
  await expect(running).toHaveText(/^\d+ running$/);
  const before = Number((await running.textContent())!.split(" ")[0]);
  await startMockAgent(page, { agentRevision: `${TRIAGE}@3`, handle: "triage-live-1" });
  await expect(running).toHaveText(`${before + 1} running`);

  await expect
    .poll(() => page.evaluate(() => window.__stores!.useViewerStore.getState().terminalVisible))
    .toBe(false);
  await triage.hover();
  await triage.getByTestId("agent-running-action").click();
  await expect(page.getByRole("tab", { name: /^Running/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.locator('[data-testid="agent-running-view"]:visible')).toBeVisible();
  await expect(page.locator('[data-testid="agent-instance"]:visible')).toHaveCount(before + 1);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { useAgentsStore } = await import(
          /* @vite-ignore */ "/src/features/agents/stores/agents-store.ts"
        );
        const s = useAgentsStore.getState();
        return { view: s.view, selected: s.selectedKey };
      }),
    )
    .toEqual({ view: "running", selected: TRIAGE });
});
