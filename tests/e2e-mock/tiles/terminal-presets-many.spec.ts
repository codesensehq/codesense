// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A workspace with forty terminals in its grid: picking another preset moves every cell, and each
 * cell keeps its pane and its terminal (nothing mounts again or re-attaches), so the change stays
 * responsive. Before, every cell remounted and re-attached its terminal, and the app froze for
 * seconds.
 */

const EXTRA_TERMINALS = 40;
/** Far above a responsive change, far below the freeze this guards against. */
const BLOCK_BUDGET_MS = 4_000;

/** The active workspace's team and id. */
const activeWorkspace = (page: Page) =>
  page.evaluate(() => {
    const { activeOrgSlug, activeTeamName } = window.__stores!.useOrgStore.getState();
    const teamKey = `${activeOrgSlug}:${activeTeamName}`;
    const ws = window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] as string;
    return { teamKey, ws };
  });

/** Pick `preset` for the workspace's grid; resolve with how long the page went without a frame,
 *  whether every pane and terminal surface is the same element as before, and how many show. */
const pickPreset = (page: Page, at: { teamKey: string; ws: string }, preset: string) =>
  page.evaluate(
    async ({ teamKey, ws, preset }) => {
      const panes = [...document.querySelectorAll("[data-pane-id]")];
      const surfaces = [...document.querySelectorAll("[data-pane-id] .xterm")];
      const t0 = performance.now();
      window.__stores!.useViewerStore.getState().setTabGridPreset(teamKey, ws, preset as never);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const blockedMs = performance.now() - t0;
      const panesAfter = new Set(document.querySelectorAll("[data-pane-id]"));
      const surfacesAfter = new Set(document.querySelectorAll("[data-pane-id] .xterm"));
      return {
        blockedMs,
        panes: panes.length,
        panesKept: panes.filter((el) => panesAfter.has(el)).length,
        surfaces: surfaces.length,
        surfacesKept: surfaces.filter((el) => surfacesAfter.has(el)).length,
        shown: [...panesAfter].filter(
          (el) => (el as HTMLElement).offsetWidth > 0 && (el as HTMLElement).offsetHeight > 0,
        ).length,
      };
    },
    { ...at, preset },
  );

test("a preset change with forty terminals keeps every cell and stays responsive @p1", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stores?.useViewerStore.getState();
          return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
        }),
      { timeout: 30_000 },
    )
    .toBe(true);
  const at = await activeWorkspace(page);
  const total = await page.evaluate(
    async ({ teamKey, ws, extra }) => {
      const store = window.__stores!.useViewerStore;
      for (let i = 0; i < extra; i++) {
        await store
          .getState()
          .addTerminalTab(teamKey, { sessionId: `shell-${crypto.randomUUID()}` }, ws);
      }
      return Object.entries(
        store.getState().terminalLayout.byKey as Record<string, { tabs: unknown[] }>,
      ).find(([key]) => key.endsWith(`|${ws}`))![1].tabs.length;
    },
    { ...at, extra: EXTRA_TERMINALS },
  );
  expect(total).toBeGreaterThan(EXTRA_TERMINALS);

  // Into the grid first: every terminal mounts once, as a cell. A pick while the last new tab
  // still settles can be undone by it, so pick until the grid shows.
  const cells = page.locator("[data-pane-id]");
  await expect(async () => {
    await pickPreset(page, at, "grid");
    await expect(cells).toHaveCount(total, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.locator("[data-pane-id] .xterm")).toHaveCount(total, { timeout: 30_000 });

  for (const preset of ["rows", "grid", "rows"]) {
    const change = await pickPreset(page, at, preset);
    test.info().annotations.push({
      type: "preset-change",
      description: `${preset}: ${Math.round(change.blockedMs)}ms`,
    });
    expect(change.panes).toBe(total);
    expect(change.panesKept).toBe(total);
    expect(change.surfaces).toBe(total);
    expect(change.surfacesKept).toBe(total);
    expect(change.shown).toBe(total);
    expect(change.blockedMs).toBeLessThan(BLOCK_BUDGET_MS);
  }
});
