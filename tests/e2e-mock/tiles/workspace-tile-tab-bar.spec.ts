// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

/**
 * With tiles on a workspace tile draws its terminals' tab bar: a workspace running three agents
 * shows three tabs, its active terminal's selected. A press on another tab shows that terminal,
 * and + New tab's Terminal row opens a fourth terminal in the workspace, selected.
 */

// The mock's second team, whose story workspace runs three agents.
const ORG = "abacus/labs";
const TEAM = "riverside";
const TEAM_KEY = `${ORG}:${TEAM}`;
// One of its agents, which finds the workspace.
const LEAD = "sess-sv-lead";

/** The terminal ids of the team's workspace that runs `session`, and the workspace's id. */
const workspaceOf = (page: Page, session: string) =>
  page.evaluate(
    ([teamKey, session]) => {
      const s = window.__stores!.useViewerStore.getState();
      const entries = Object.entries(
        s.terminalLayout.byKey as Record<string, { tabs: { id: string }[]; active?: string }>,
      );
      const [key, layout] = entries.find(
        ([key, l]) => key.startsWith(`${teamKey}|`) && l.tabs.some((t) => t.id === session),
      )!;
      const id = (s.workspaces[teamKey] as { id: string }[]).find((w) =>
        key.endsWith(`|${w.id}`),
      )!.id;
      return { id, tabs: layout.tabs.map((t) => t.id), active: layout.active };
    },
    [TEAM_KEY, session] as const,
  );

test("a workspace tile draws a tab per terminal, shows one on a press and opens a new one @p0", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stores?.useViewerStore.getState();
          return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
        }),
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [ORG, TEAM] as const,
  );
  const story = await workspaceOf(page, LEAD);
  expect(story.tabs).toHaveLength(3);
  await page.evaluate(
    ([teamKey, id]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, id),
    [TEAM_KEY, story.id] as const,
  );

  const bar = page.locator(`[data-tile-frame="${story.id}"] > [data-testid="tile-tab-bar"]`);
  const tabs = bar.getByRole("tab");
  await expect(tabs).toHaveCount(3);
  await expect(bar.locator("[data-tile-tab]")).toHaveCount(3);
  expect(
    await bar
      .locator("[data-tile-tab]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-tile-tab"))),
  ).toEqual(story.tabs);
  const active = (await workspaceOf(page, LEAD)).active ?? story.tabs[0];
  await expect(bar.locator(`[data-tile-tab="${active}"] [role="tab"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.screenshot({ path: testInfo.outputPath("three-agents-three-tabs.png") });

  // A press on another agent's tab shows its terminal.
  const other = story.tabs.find((id) => id !== active)!;
  await bar.locator(`[data-tile-tab="${other}"] [role="tab"]`).click();
  await expect.poll(async () => (await workspaceOf(page, LEAD)).active).toBe(other);
  await expect(bar.locator(`[data-tile-tab="${other}"] [role="tab"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // + New tab's menu, Terminal row: a fourth terminal in the workspace, selected.
  await bar.getByRole("button", { name: "New tab" }).click();
  await page.locator('[data-new-tab-row="Terminal"]').click();
  await expect(tabs).toHaveCount(4);
  const after = await workspaceOf(page, LEAD);
  expect(after.tabs).toHaveLength(4);
  const added = after.tabs.find((id) => !story.tabs.includes(id))!;
  await expect(bar.locator(`[data-tile-tab="${added}"] [role="tab"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.screenshot({ path: testInfo.outputPath("new-terminal-fourth-tab.png") });
});
