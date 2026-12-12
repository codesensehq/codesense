// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

/**
 * A first launch with the right slot on (it follows the bottom slot, `tilesBottomSlot`): the right
 * area opens at its kept width showing the Foreman workspace, its tile and its one agent there, and
 * main doesn't show it. With the bottom slot off there is no right slot, and the Foreman lands
 * where it always has, in a bottom pane its open doesn't show. A later
 * launch never places it again, and keeps the width the person dragged. Nothing here skips the
 * Foreman landing.
 */

/** The Foreman workspace's id, from the file the app and the backend read it from. */
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;
/** A fresh install: no context repo of the person's own, nothing opened before. */
const FIRST_LAUNCH = "/?tiles=on&scenario=noOrg&firstLaunch=on";

/** The bottom slot's setting, which the right slot follows. */
const slots = (page: Page, on: boolean) =>
  page.addInitScript((on) => {
    if (on) localStorage.setItem("mock.tilesBottomSlot", "on");
  }, on);

const column = (page: Page) => page.getByTestId("right-slot-column");
const width = async (page: Page) => (await column(page).boundingBox())?.width ?? 0;
const ratio = (page: Page) =>
  page.evaluate(() => window.__stores?.useViewerStore.getState().rightPaneRatio ?? null);

/** The workspace id right shows, or null. */
const rightShows = (page: Page) =>
  page.evaluate(async (module) => {
    const { useSlotAreas } = await import(/* @vite-ignore */ module);
    const key = useSlotAreas.getState().bindings.right as string | undefined;
    return key ? key.slice(key.indexOf("|") + 1) : null;
  }, "/src/features/shell/slots/slot-areas.ts");

/** The active team's active workspace: what the foreground (main) shows. */
const mainActive = (page: Page) =>
  page.evaluate(() => {
    const stores = window.__stores;
    if (!stores) return null;
    const { activeOrgSlug, activeTeamName } = stores.useOrgStore.getState();
    const team = `${activeOrgSlug}:${activeTeamName}`;
    return stores.useViewerStore.getState().activeWorkspace[team] ?? null;
  });

/** The terminal sessions running in the Foreman workspace, in any team. */
const foremanSessions = (page: Page) =>
  page.evaluate(
    async ([store, id]) => {
      const { selectRunningTerminalTabIndex } = await import(/* @vite-ignore */ store);
      const index = selectRunningTerminalTabIndex(window.__stores!.useViewerStore.getState());
      const tabs = Object.values(index).flatMap(
        (byWs) => (byWs as Record<string, { sessionId: string }[]>)[id] ?? [],
      );
      return [...new Set(tabs.map((t) => t.sessionId))];
    },
    ["/src/shared/stores/viewer-store.ts", FOREMAN] as const,
  );

const foremanBody = (page: Page) =>
  page.locator(`[data-tile-body="${FOREMAN}"][data-tile-shown="true"]`);

test("a first launch opens right at its kept width, showing the Foreman, and main doesn't @p0", async ({
  page,
}) => {
  await slots(page, true);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(FIRST_LAUNCH);
  await expect.poll(() => rightShows(page), { timeout: 60_000 }).toBe(FOREMAN);
  await expect(column(page)).toBeVisible();
  expect(await ratio(page)).toBe(0.33);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);

  // Its tile draws inside right, running the Foreman.
  const body = foremanBody(page);
  await expect(body).toBeVisible();
  await expect(body.getByRole("tab", { name: /Foreman/ })).toBeVisible();
  const box = (await body.boundingBox())!;
  const col = (await column(page).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(col.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(col.x + col.width + 1);

  // The Foreman's one shown tile is right's: main's tree draws none, and there is one Foreman.
  await expect(foremanBody(page)).toHaveCount(1);
  await expect(page.getByRole("tab", { name: /Foreman/ })).toHaveCount(1);
  expect(await foremanSessions(page)).toHaveLength(1);
});

test("with the bottom slot off, there is no right slot and a first launch lands on the Foreman where it always has @p1", async ({
  page,
}) => {
  await slots(page, false);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(FIRST_LAUNCH);
  await expect.poll(() => mainActive(page), { timeout: 60_000 }).toBe(FOREMAN);
  await expect(column(page)).toHaveCount(0);
  // Its open leaves the bottom pane as the first run settled it; shown, the Foreman is there.
  await page.evaluate(async (panes) => {
    const { globalPaneState, toggleGlobalPane } = await import(/* @vite-ignore */ panes);
    if (globalPaneState("bottom") === "hidden") {
      const { activeOrgSlug, activeTeamName } = window.__stores!.useOrgStore.getState();
      toggleGlobalPane("bottom", `${activeOrgSlug}:${activeTeamName}`);
    }
  }, "/src/features/shell/lib/global-panes.ts");
  await expect(foremanBody(page)).toBeVisible();
});

test("a later launch keeps right's dragged width and never places the Foreman again @p0", async ({
  page,
}) => {
  await slots(page, true);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`${FIRST_LAUNCH}&persist=session`);
  await expect.poll(() => rightShows(page), { timeout: 60_000 }).toBe(FOREMAN);
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);

  const edge = (await page.getByTestId("right-slot-edge").boundingBox())!;
  const before = await ratio(page);
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 - 120, edge.y + edge.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => ratio(page)).not.toBe(before);
  const dragged = await ratio(page);

  // Let the save land, then relaunch reading it: no longer a first launch.
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(() => ratio(page).catch(() => null), { timeout: 60_000 }).toBe(dragged);
  // Until right's binding is kept across a launch, right comes back empty: the
  // default is not applied again, so the Foreman lands where a later start lands it.
  await page.waitForTimeout(2000);
  expect(await rightShows(page)).toBeNull();
});

// Once right's binding is kept across a launch, a right the person moved to another
// workspace comes back with it, not the Foreman.
test.fixme("a later launch brings back the workspace the person put in right @p1", async () => {});
