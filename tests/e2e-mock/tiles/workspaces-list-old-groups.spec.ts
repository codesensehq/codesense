// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";

/**
 * A team whose saved state still has the old flat workspace groups: the first launch that shows
 * its Workspaces list finds each group as a nested workspace of the same name, holding the
 * group's workspaces, and the old groups are gone from the viewer's state.
 */

const ORG = "abacus/labs";
const TEAM = "riverside";
const RIVERSIDE = `${ORG}:${TEAM}`;
const GROUP = "Release checks";

type Seeded = { members: string[] };

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(
    ([team, group]) => {
      localStorage.setItem("mock.tilesBottomSlot", "on");
      localStorage.setItem("mock.tilesMainWorkspace", "on");
      const seeded: Seeded = { members: [] };
      (window as unknown as { __seeded: Seeded }).__seeded = seeded;
      // Every read is the saved state an older build left (the prefs hub reads it too): the
      // team's two first open workspaces in one old group, and no team flagged as migrated.
      (window as unknown as { __mockAppState: (text: string) => string }).__mockAppState = (
        text,
      ) => {
        const state = JSON.parse(text);
        const viewer = (state.viewer ??= {});
        const open = ((viewer.workspaces ?? {})[team] ?? []) as { id: string; kind: string }[];
        if (seeded.members.length === 0)
          seeded.members = open
            .filter((ws) => ws.kind !== "root")
            .slice(0, 2)
            .map((ws) => ws.id);
        viewer.customGroupsByTeam = {
          [team]: [{ id: "old-group", name: group, workspaceIds: seeded.members }],
        };
        viewer.workspaceGroupVersionsByTeam = { [team]: 3 };
        if (!viewer.workspaceParentsMigrated?.[team]) {
          delete viewer.workspaceParentsMigrated;
          delete viewer.workspaceParentsByRepo;
        }
        return JSON.stringify(state);
      };
    },
    [RIVERSIDE, GROUP] as const,
  );
});

async function openList(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=teams&tiles=on");
  await expect.poll(() => mainSlotOn(page), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).not.toMatch(/undefined|null/);
  await page.evaluate(
    ([org, team]) => {
      const store = window.__stores!.useOrgStore.getState();
      store.setActiveOrg(org);
      store.setActiveTeam(team);
    },
    [ORG, TEAM] as const,
  );
  await expect.poll(() => activeTeamKey(page), { timeout: 30_000 }).toBe(RIVERSIDE);
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

test("a team's old groups show as nested workspaces of the same name, with their workspaces @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openList(page);
  const members = await page.evaluate(
    () => (window as unknown as { __seeded: Seeded }).__seeded.members,
  );
  expect(members.length, "the saved state has open workspaces to group").toBeGreaterThan(0);

  // The group became a named workspace of its name, flagged for the team, its members under it.
  await expect
    .poll(() =>
      page.evaluate(
        (team) => window.__stores!.useViewerStore.getState().workspaceParentsMigrated[team],
        RIVERSIDE,
      ),
    )
    .toBe(true);
  const { parents, viewer } = await page.evaluate(() => {
    const state = window.__stores!.useViewerStore.getState();
    return {
      parents: state.workspaceParentsByRepo["abacus/labs"] ?? {},
      viewer: Object.keys(state),
    };
  });
  const parentId = parents[members[0]];
  expect(parentId, "the first member has a parent").toBeTruthy();
  for (const id of members) expect(parents[id]).toBe(parentId);
  expect(viewer).not.toContain("customGroupsByTeam");
  expect(viewer).not.toContain("workspaceGroupVersionsByTeam");

  // The list shows the parent by the group's name; its members sit under it.
  const sort = list.getByTestId("workspaces-sort");
  while ((await sort.innerText()).trim() !== "Name") await sort.click();
  const parentRow = list.locator(`[data-workspace-row='${parentId}']`);
  await expect(parentRow.locator("button[data-tree-nav]")).toHaveText(GROUP);
  const show = parentRow.getByRole("button", { name: /^Show .*'s tiles$/ });
  if (await show.count()) await show.click();
  for (const id of members)
    await expect(list.locator(`[data-workspace-row='${id}']`)).toHaveAttribute("data-depth", "1");
  // No old group word shows in the list.
  await expect(list.getByText(/workspace group/i)).toHaveCount(0);
});
