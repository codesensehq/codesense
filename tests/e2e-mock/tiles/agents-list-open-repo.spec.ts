// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "../../support/quarantine-playwright";

/**
 * With tiles on, the saved-agent list shows Mine and the open context repo's agents, and names no
 * team. It runs in the mock backend's `?agents=repos` world: the fixture repo `acme/widgets` holds
 * the team agents, `other/repo` holds one more, and the bundled docs repo (open at boot) holds the
 * Foreman. A tiles-off boot is the twin that still groups by team.
 *
 * `CI=1 PORT=<free port> pnpm test:e2e:mock tests/e2e-mock/tiles/agents-list-open-repo.spec.ts`
 */

const WIDGETS = ["acme/backend/triage", "acme/backend/scribe"];
const AUDITOR = "other/repo/ops/auditor";
const FOREMAN = "codesense/docs/getting-started/foreman-claude";
/** The Foreman's workspace. */
const FOREMAN_WS: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;

async function boot(page: Page, tiles: "on" | "off") {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/?scenario=onboarded&repos=edge&agents=repos&tiles=${tiles}`);
  await page.waitForFunction(() =>
    window.__stores?.useOrgStore.getState().orgs.some((o) => o.slug === "scratch"),
  );
}

async function openAgentsPage(page: Page) {
  // The menu can swallow the first click while the app is still booting: retry the opening.
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId("identity-menu-agents")).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId("identity-menu-agents").click();
  await expect(page.getByTestId("agents-tab")).toBeVisible();
  await page.evaluate(() => window.__stores!.useViewerStore.setState({ terminalVisible: false }));
  // The Agents list is the nav's Agents view, on its Agent management tab; the nav opens on
  // Workspaces, and its Agents view on Live agents.
  await page.getByRole("radio", { name: /^Agents/ }).click();
  await page.getByRole("tab", { name: "Agent management" }).click();
  await expect(page.getByTestId("agent-row").first()).toBeVisible();
}

async function switchTo(page: Page, slug: string) {
  await expect(async () => {
    await page.getByTestId("identity-menu-trigger").click();
    await expect(page.getByTestId(`org-switcher-row-${slug}`)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByTestId(`org-switcher-row-${slug}`).click();
  await expect
    .poll(() => page.evaluate(() => window.__stores!.useOrgStore.getState().activeOrgSlug))
    .toBe(slug);
}

const keys = (page: Page) =>
  page
    .locator('[data-testid="agent-row"]:visible')
    .evaluateAll((rows) => rows.map((r) => (r as HTMLElement).dataset.agentKey ?? ""));

test("the list follows the open repo, with the Foreman in its own repo and no team label @p0", async ({
  page,
}) => {
  await boot(page, "on");
  await openAgentsPage(page);
  // The Foreman's own repo, the bundled docs, becomes the open one.
  await page.evaluate(() =>
    window.__stores!.useOrgStore.setState({ activeOrgSlug: "codesense/docs" }),
  );

  // The bundled docs repo is open: Mine and the Foreman, nothing of another repo.
  await page.evaluate(async () => {
    const { openAgentManagement } =
      await import("/src/features/workspaces-nav/lib/agents-nav-tab.ts");
    openAgentManagement();
  });
  await expect.poll(() => keys(page)).toContain(FOREMAN);
  const docsKeys = await keys(page);
  expect(docsKeys.filter((k) => !k.startsWith("_personal/"))).toEqual([FOREMAN]);
  await expect(page.getByTestId("agent-team-group")).toHaveCount(0);
  await expect(page.getByText("getting-started")).toHaveCount(0);

  // Its row carries no team or repo label.
  const foreman = page.locator(`[data-testid="agent-row"][data-agent-key="${FOREMAN}"]:visible`);
  await expect(foreman).toContainText("Foreman");
  await expect(foreman).not.toContainText("getting-started");

  // Another repo, no reload: its agents replace the Foreman, and the other repo's stay out.
  await switchTo(page, "acme/widgets");
  await expect.poll(() => keys(page)).toEqual(expect.arrayContaining(WIDGETS));
  const widgetsKeys = await keys(page);
  expect(widgetsKeys).not.toContain(FOREMAN);
  expect(widgetsKeys).not.toContain(AUDITOR);
  await expect(page.getByTestId("agent-team-group")).toHaveCount(0);

  // A shared agent, picked in the nav's list, reads "Shared" on the Agents page, with no team or
  // org.
  await page.locator(`[data-testid="agent-row"][data-agent-key="${WIDGETS[0]}"]:visible`).click();
  // The header row: the agent's name, then its scope beside it.
  const header = page.getByTestId("agents-tab").locator("h2", { hasText: "Triage" }).locator("..");
  await expect(header).toContainText("Shared");
  await expect(header).not.toContainText("backend");
  await expect(header).not.toContainText("acme");

  // The Foreman is not listed here, and its workspace still opens.
  await page.getByTestId("identity-menu-trigger").click();
  await page.getByTestId("identity-menu-foreman").click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { activeOrgSlug, activeTeamName } = window.__stores!.useOrgStore.getState();
        const teamKey = `${activeOrgSlug}:${activeTeamName}`;
        return window.__stores!.useViewerStore.getState().activeWorkspace?.[teamKey] ?? null;
      }),
    )
    .toBe(FOREMAN_WS);
});

test("the launch menu lists the open repo's agents, flat, and a requested key still launches @p0", async ({
  page,
}) => {
  await boot(page, "on");
  await openAgentsPage(page);
  await switchTo(page, "acme/widgets");
  await expect.poll(() => keys(page)).toEqual(expect.arrayContaining(WIDGETS));

  await page.locator(`[data-testid="agent-row"][data-agent-key="${WIDGETS[0]}"]:visible`).click();
  await page.getByTestId("agent-detail-launch").click();
  const sheet = page.getByTestId("agent-launch-sheet");
  await expect(sheet).toBeVisible();
  await sheet.getByTestId("launch-agent").click();
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: /Scribe/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /Auditor/ })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: /Foreman/ })).toHaveCount(0);
  await expect(menu.getByText("Mine", { exact: true })).toHaveCount(0);
  await expect(menu.getByText("backend · acme/widgets")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A request that names an agent outside the open repo still selects it.
  await page.evaluate(async (key) => {
    const { openLaunchSheet } = await import("/src/features/agents/lib/launch-sheet.ts");
    openLaunchSheet({ teamKey: "acme/widgets:default", agentKey: key });
  }, AUDITOR);
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId("launch-agent")).toContainText("Auditor");
});

test("the search has no team token and New agent names no team @p0", async ({ page }) => {
  await boot(page, "on");
  await switchTo(page, "acme/widgets");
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
  const view = page.locator('[data-testid="nav-agents-view"]:visible');
  await expect(view).toBeVisible();
  const search = view.getByRole("searchbox", { name: "Find an agent" });
  await expect(search).toBeVisible();
  await expect(view.getByRole("searchbox", { name: /team:/ })).toHaveCount(0);

  // `team:` is plain text now: it matches no agent's name.
  await search.fill("team:backend");
  await expect(view.getByTestId("agent-list-empty")).toBeVisible();
  await search.fill("");

  await view.getByRole("button", { name: "New agent" }).click();
  const dialog = page.getByTestId("new-agent-dialog");
  await expect(dialog.getByTestId("new-agent-scope-personal")).toBeVisible();
  await expect(dialog.getByTestId("new-agent-scope-team")).toHaveText("Shared");
  await expect(dialog).not.toContainText("Team ·");
  await expect(dialog).not.toContainText("backend");
});

test("tiles off keeps the team groups and every repo's agents @p1", async ({ page }) => {
  await boot(page, "off");
  await openAgentsPage(page);
  await expect
    .poll(() => keys(page))
    .toEqual(expect.arrayContaining([...WIDGETS, AUDITOR, FOREMAN]));
  await expect(page.getByTestId("agent-team-group").first()).toBeVisible();
});
