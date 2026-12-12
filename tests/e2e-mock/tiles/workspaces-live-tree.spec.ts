// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, mainSlotOn, skipForemanLanding } from "./fixtures/app-layout";
import { sessionCalls, sessions as terminalSessions, watchIpc } from "./fixtures/slot-sessions";

/**
 * The left nav's Workspaces list as the one list of workspaces (`?agents=team&tiles=on`, both
 * slots on): no open-work strip draws anywhere; the nav opens on the Workspaces view; a click on a
 * row's name shows its workspace and expands nothing; ⌘2 shows slot 2's workspace and scrolls its
 * row into the list's view; and switching back and forth leaves every agent session as it was.
 */

// The agents world's team, its workspaces in the repo `acme/widgets`.
const TEAM_KEY = "acme/widgets:default";
const REPO = "acme/widgets";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesMainWorkspace", "on");
  });
});

async function openApp(page: Page, height = 950) {
  await page.setViewportSize({ width: 1600, height });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => mainSlotOn(page), { timeout: 30_000 }).toBe(true);
  // New workspaces are kept in memory only.
  await page.evaluate(async () => {
    const records = await import("/src/shared/stores/named-workspaces.ts");
    records.setNamedWorkspacesPersistence({
      list: async () => [],
      put: async () => {},
      delete: async () => {},
    });
  });
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await expect(list).toBeVisible();
  return list;
}

const active = (page: Page) =>
  page.evaluate(
    (team) => window.__stores!.useViewerStore.getState().activeWorkspace[team] ?? null,
    TEAM_KEY,
  );

/** Makes named workspaces `names` in the team; returns their ids. */
const makeWorkspaces = (page: Page, names: string[]) =>
  page.evaluate(
    async ([teamKey, names]) => {
      const app = await import(
        /* @vite-ignore */ "/src/features/viewer/lib/named-workspaces-app.ts"
      );
      const out: string[] = [];
      for (const name of names) out.push((await app.newNamedWorkspace(teamKey, { name }))!);
      return out;
    },
    [TEAM_KEY, names] as const,
  );

/** The agent sessions the mock host runs, as the app lists them. */
const agentSessions = (page: Page) =>
  page.evaluate(async () => {
    const { useInboxSessionsStore } =
      await import("/src/features/inbox/hooks/use-inbox-sessions.ts");
    return useInboxSessionsStore
      .getState()
      .sessions.map((s: { sessionId: string }) => s.sessionId)
      .sort();
  });

const blur = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

test("no open-work strip draws, and the nav opens on the Workspaces view @p0", async ({ page }) => {
  const list = await openApp(page);
  await expect(page.locator('[data-testid="open-work-strip"]')).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Open work" })).toHaveCount(0);
  await expect(page.locator("[data-strip-chip]")).toHaveCount(0);
  // The bar keeps only its controls, at main's foot (there is no app-wide top bar).
  await expect(
    page.locator("[data-workspace-slot='main']").getByTestId("workspace-bar-chrome"),
  ).toBeVisible();
  // Workspaces is the nav's view with no choice saved.
  await expect(page.getByRole("radio", { name: "Workspaces" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(list.getByRole("tree", { name: "Workspaces" })).toBeVisible();
  await expect(list.getByTestId("workspaces-sort")).toHaveCount(0);
});

test("a click on a row's name shows its workspace and expands nothing @p0", async ({ page }) => {
  const list = await openApp(page);
  const [parent, child] = await makeWorkspaces(page, ["Release train", "Release notes"]);
  await page.evaluate(
    ([repo, parents]) =>
      window.__stores!.useViewerStore.getState().setWorkspaceParents(repo, parents),
    [REPO, { [child]: parent }] as const,
  );
  const rowOf = (id: string) => list.locator(`[data-workspace-row="${id}"]`);
  const item = list
    .getByRole("treeitem")
    .filter({ has: page.locator(`[data-workspace-row="${parent}"]`) })
    .first();
  // Collapsed to start, whatever the nest left.
  const hide = rowOf(parent).getByRole("button", { name: /^Hide .*'s tiles$/ });
  if (await hide.count()) await hide.click();
  await expect(rowOf(child)).toHaveCount(0);
  // Show another workspace first, so the click is a switch.
  const other = list
    .locator(`[data-workspace-row][data-state="open"]:not([data-workspace-row="${parent}"])`)
    .first();
  await other.locator("[data-tree-nav]").click();
  await expect.poll(() => active(page)).not.toBe(parent);

  await rowOf(parent).locator("[data-tree-nav]").click();
  await expect.poll(() => active(page)).toBe(parent);
  await expect(rowOf(parent).locator("[data-tree-nav]")).toHaveAttribute("aria-current", "page");
  // Selected, not expanded: its child's row stays hidden.
  await page.waitForTimeout(300);
  await expect(rowOf(child)).toHaveCount(0);
  await expect(item).toHaveAttribute("aria-expanded", "false");
});

test("⌘2 shows slot 2's workspace and scrolls its row into the list's view @p1", async ({
  page,
}) => {
  // A short window and many workspaces, so the list scrolls.
  const list = await openApp(page, 560);
  await makeWorkspaces(
    page,
    Array.from({ length: 14 }, (_, i) => `Scroll ${String(i + 1).padStart(2, "0")}`),
  );
  const tree = list.getByRole("tree", { name: "Workspaces" });
  await expect
    .poll(() => tree.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(100);
  const second = list.locator("[data-workspace-row]:has([data-jump-slot='2'])");
  await expect(second).toHaveCount(1);
  const id = (await second.getAttribute("data-workspace-row"))!;
  // Away from slot 2, the list scrolled to its end, and the pointer and focus off the list.
  if ((await active(page)) === id) await page.keyboard.press("ControlOrMeta+1");
  await expect.poll(() => active(page)).not.toBe(id);
  await tree.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect.poll(() => tree.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.mouse.move(1000, 400);
  await blur(page);

  await page.keyboard.press("ControlOrMeta+2");
  await expect.poll(() => active(page)).toBe(id);
  await expect(second.locator("[data-tree-nav]")).toHaveAttribute("aria-current", "page");
  // The row lies inside the list's scroll area.
  const inView = () =>
    page.evaluate((ws) => {
      const row = document.querySelector<HTMLElement>(
        `[data-testid="workspaces-list"] [data-workspace-row="${ws}"]`,
      );
      const scroller = row?.closest<HTMLElement>('[role="tree"]');
      if (!row || !scroller) return false;
      const r = row.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      return r.top >= s.top - 1 && r.bottom <= s.bottom + 1;
    }, id);
  await expect.poll(inView).toBe(true);
});

test("switching between two workspaces 20 times leaves every session as it was @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const list = await openApp(page);
  const open = list.locator('[data-workspace-row][data-state="open"]');
  await expect.poll(() => open.count()).toBeGreaterThanOrEqual(2);
  const [a, b] = await open.evaluateAll((els) =>
    els.slice(0, 2).map((el) => el.getAttribute("data-workspace-row")!),
  );
  await expect.poll(() => agentSessions(page)).not.toEqual([]);
  // Settled: the world's sessions read the same twice in a row.
  await page.waitForTimeout(500);
  const agentsBefore = await agentSessions(page);
  const terminalsBefore = await terminalSessions(page, TEAM_KEY);
  await watchIpc(page);

  for (let i = 0; i < 20; i += 1) {
    const id = i % 2 === 0 ? a : b;
    await list.locator(`[data-workspace-row="${id}"] [data-tree-nav]`).click();
    await expect.poll(() => active(page)).toBe(id);
  }

  await page.waitForTimeout(500);
  expect(await agentSessions(page)).toEqual(agentsBefore);
  expect(await terminalSessions(page, TEAM_KEY)).toEqual(terminalsBefore);
  expect(await sessionCalls(page)).toEqual([]);
});
