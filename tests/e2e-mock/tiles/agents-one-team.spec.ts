// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * With tiles on, a context repo has one team and the UI never names it: the Agents page, an
 * agent's details, the launch sheet and New agent show no team word. A Shared agent lands in the
 * open repo's team, and the team the repo is on is the one whose agents show. It runs in the
 * mock backend's `?agents=repos` world, with the fixture repo `acme/widgets` open.
 *
 * `CI=1 PORT=<free port> pnpm test:e2e:mock tests/e2e-mock/tiles/agents-one-team.spec.ts`
 */

const REPO = "acme/widgets";
const TRIAGE = "acme/backend/triage";
const TEAM_WORD = /\bteams?\b/i;

async function boot(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?scenario=onboarded&repos=edge&agents=repos&tiles=on`);
  await page.waitForFunction(() =>
    window.__stores?.useOrgStore.getState().orgs.some((o) => o.slug === "scratch"),
  );
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId(`org-switcher-row-${REPO}`)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId(`org-switcher-row-${REPO}`).click();
  await expect
    .poll(() => page.evaluate(() => window.__stores!.useOrgStore.getState().activeOrgSlug))
    .toBe(REPO);
}

/** The Agents page: the nav's Agents view lists them, the tab shows the one picked. */
async function openAgentsPage(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = window.__stores?.useViewerStore.getState();
        return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
      }),
    )
    .toBe(true);
  await page.evaluate(async () => {
    const { openAgentManagement } =
      await import("/src/features/workspaces-nav/lib/agents-nav-tab.ts");
    openAgentManagement();
  });
  await page.evaluate(() => window.__stores!.useViewerStore.setState({ terminalVisible: false }));
  await expect(navView(page)).toBeVisible();
  await expect(navView(page).getByTestId("agent-row").first()).toBeVisible();
}

const navView = (page: Page) => page.locator('[data-testid="nav-agents-view"]:visible');

/** Every shared (team-scoped) agent the store holds, with where it is stored. */
const teamRows = (page: Page) =>
  page.evaluate(async () => {
    const { useAgentsStore } = await import("/src/features/agents/stores/agents-store.ts");
    return (useAgentsStore.getState().rows ?? [])
      .filter((r) => r.scope === "team")
      .map((r) => ({ key: r.key, org: r.org, team: r.team }));
  });

const activeTeam = (page: Page) =>
  page.evaluate(() => window.__stores!.useOrgStore.getState().activeTeamName);

test("the agents page, an agent and its launch sheet name no team @p0", async ({ page }) => {
  await boot(page);
  await openAgentsPage(page);
  await expect(navView(page)).not.toContainText(TEAM_WORD);

  await navView(page).locator(`[data-testid="agent-row"][data-agent-key="${TRIAGE}"]`).click();
  const tab = page.getByTestId("agents-tab");
  await expect(tab.locator("h2", { hasText: "Triage" })).toBeVisible();
  await expect(tab.getByText("Shared", { exact: true })).toBeVisible();
  await expect(tab).not.toContainText(TEAM_WORD);

  await page.getByTestId("agent-detail-launch").click();
  const sheet = page.getByTestId("agent-launch-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("launch-where-team-workspace")).toHaveText("Shared folder");
  await expect(sheet).not.toContainText(TEAM_WORD);
});

test("the open repo's one team is the one shown, and Shared saves to it @p0", async ({ page }) => {
  await boot(page);
  // The repo is on its team: that team's agents are the ones listed.
  const team = await activeTeam(page);
  expect(team).toBeTruthy();
  await openAgentsPage(page);
  const shown = await navView(page)
    .getByTestId("agent-row")
    .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.agentKey ?? ""));
  const all = await teamRows(page);
  const shared = all.filter((r) => r.org === REPO);
  expect(shared.length).toBeGreaterThan(0);
  for (const row of shared) expect(shown).toContain(row.key);

  // New agent from a template, as Shared: it lands in the open repo's team.
  const before = new Set(all.map((r) => r.key));
  await navView(page).getByRole("button", { name: "New agent" }).click();
  const dialog = page.getByTestId("new-agent-dialog");
  await dialog.getByTestId("new-agent-scope-team").click();
  await expect(dialog).not.toContainText(TEAM_WORD);
  await dialog.getByRole("button", { name: /^Use / }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () =>
      (await teamRows(page))
        .filter((r) => !before.has(r.key))
        .map((r) => ({ org: r.org, team: r.team })),
    )
    .toEqual([{ org: REPO, team }]);
});
