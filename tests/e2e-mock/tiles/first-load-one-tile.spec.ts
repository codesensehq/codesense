// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import {
  CROWDED_TAB_COUNT,
  crowdedTabIds,
  staleForegroundLayout,
} from "../../fixtures/legacy-launch-layouts";

/**
 * A first launch with tiles on (`?tiles=on`) and no group file, over saved state a long-used
 * flag-off build left: a custom foreground tree of 34 leaves, most naming long-gone workspaces,
 * and a workspace whose host grids 42 open terminals. The foreground draws no leaf of the old
 * tree, and the workspace shows its terminals as tabs of one tile, never a column each.
 */

const PINS = "/src/features/shell/lib/pinned-edge-store.ts";
/** Stands in for the active workspace's id in the saved tree, filled in at load. */
const ACTIVE = "__active__";

type Launch = { onlyActive: boolean; crowded: boolean };

/** Boots `url` with app-state and the terminal host's snapshot rewritten as `launch` says. */
async function boot(page: Page, url: string, launch: Launch) {
  await page.addInitScript(
    ([active, layout, tabIds, launch]) => {
      type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
      type Internals = { invoke: Invoke };
      type Layout = {
        tabs: Array<{ session: string; name: string }>;
        lastActive: string | null;
        grid: { paned: string[]; collapsed: boolean };
      };
      const activeIds = new Set<string>();
      // Every team holds the stale tree, its active workspace its one live leaf.
      (window as unknown as { __mockAppState: (text: string) => string }).__mockAppState = (
        text,
      ) => {
        const state = JSON.parse(text);
        const viewer = (state.viewer ??= {});
        viewer.foregroundLayout = {};
        viewer.foregroundLayoutByRail = {};
        viewer.terminalTabGridSizes = {};
        // Every team holds the stale tree, its active workspace its one live leaf.
        for (const [teamKey, id] of Object.entries(viewer.activeWorkspace ?? {})) {
          activeIds.add(`${teamKey}|${id}`);
          viewer.foregroundLayout[teamKey] = JSON.parse(
            JSON.stringify(layout).replaceAll(active, String(id)),
          );
          if (launch.onlyActive && viewer.workspaces?.[teamKey])
            viewer.workspaces[teamKey] = viewer.workspaces[teamKey].filter(
              (w: { id: string }) => w.id === id,
            );
        }
        return JSON.stringify(state);
      };
      let installed: Internals;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => installed,
        set: (internals: Internals) => {
          installed = internals;
          const original = internals.invoke.bind(internals);
          internals.invoke = async (command, args = {}) => {
            const out = await original(command, args);
            if (command === "terminal_layout_snapshot") {
              type Reply = { snapshot?: { workspaces?: Record<string, Layout> } };
              const replies = (Array.isArray(out) ? out : [out]) as Reply[];
              for (const reply of replies) {
                const workspaces = reply?.snapshot?.workspaces;
                if (!workspaces) continue;
                for (const key of Object.keys(workspaces)) {
                  if (launch.onlyActive && !activeIds.has(key)) delete workspaces[key];
                }
                const key = Object.keys(workspaces).find((k) => activeIds.has(k));
                if (!key || !launch.crowded) continue;
                const layout = workspaces[key];
                const first = layout.tabs[0];
                layout.tabs = tabIds.map((session) => ({ ...first, session, name: session }));
                layout.lastActive = tabIds[6];
                const viewer = (
                  reply as { snapshot: { viewer?: { active: Record<string, string> } } }
                ).snapshot.viewer;
                if (viewer) viewer.active[key] = tabIds[6];
                layout.grid = { ...layout.grid, paned: [...tabIds], collapsed: false };
              }
              return out;
            }
            return out;
          };
        },
      });
    },
    [ACTIVE, staleForegroundLayout([ACTIVE]), crowdedTabIds(), launch] as const,
  );
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(url);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const s = window.__stores?.useViewerStore.getState();
          return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
        }),
      // Boot runs the whole launch under parallel workers; the default 5 s runs out locally.
      { timeout: 20_000 },
    )
    .toBe(true);
}

/** The keys of the foreground's tile frames, the right bar's pins left out. */
const frameKeys = (page: Page) =>
  page.evaluate(async (module) => {
    const { usePinnedEdge } = await import(/* @vite-ignore */ module);
    const pins = new Set<string>(usePinnedEdge.getState().pins);
    return [...document.querySelectorAll<HTMLElement>("[data-tile-frame]")]
      .map((el) => el.dataset.tileFrame ?? "")
      .filter((key) => !pins.has(key));
  }, PINS);

/** The active team's open workspaces and its active one. */
const workspaces = (page: Page) =>
  page.evaluate(() => {
    const { activeOrgSlug, activeTeamName } = window.__stores!.useOrgStore.getState();
    const teamKey = `${activeOrgSlug}:${activeTeamName}`;
    const s = window.__stores!.useViewerStore.getState();
    return {
      open: (s.workspaces[teamKey] ?? []).map((w: { id: string }) => w.id) as string[],
      active: s.activeWorkspace[teamKey] as string,
    };
  });

test("one open workspace: the foreground is one tile, the active workspace, and no stale leaf @p0", async ({
  page,
}) => {
  await boot(page, "/?agents=team&tiles=on", { onlyActive: true, crowded: false });
  const { open, active } = await workspaces(page);
  expect(open).toEqual([active]);
  await expect.poll(() => frameKeys(page)).toEqual([active]);
});

test("several open workspaces: one tile each, and no stale leaf @p0", async ({ page }) => {
  await boot(page, "/?agents=team&tiles=on", { onlyActive: false, crowded: false });
  const { open } = await workspaces(page);
  expect(open.length).toBeGreaterThan(1);
  await expect
    .poll(async () => (await frameKeys(page)).filter((key) => !key.includes(":")).sort())
    .toEqual(open.filter((id) => !id.includes(":")).sort());
  const keys = await frameKeys(page);
  for (const id of open) expect(keys).toContain(id);
  expect(keys.filter((key) => key.startsWith("ws-stale-"))).toEqual([]);
});

test("42 open terminals the host grids: one tile holds them all as tabs, the active one shown @p0", async ({
  page,
}) => {
  await boot(page, "/?agents=team&tiles=on", { onlyActive: true, crowded: true });
  const { active } = await workspaces(page);
  await expect.poll(() => frameKeys(page)).toEqual([active]);
  const tile = page.locator(`[data-tile-frame="${active}"]`);
  // One body, the active terminal's, where the host's grid drew a cell per terminal.
  const shown = tile.locator('[data-testid^="terminal-grid-caption-status-"]');
  await expect(shown).toHaveCount(1);
  await expect(shown).toHaveAttribute("data-testid", "terminal-grid-caption-status-tab-07");
  // Every terminal is still the workspace's, as a tab, and the host's grid is untouched.
  expect(
    await page.evaluate(() => {
      const layouts = Object.values(
        window.__stores!.useViewerStore.getState().terminalLayout.byKey,
      ) as { tabs: unknown[]; grid: { paned: unknown[] } }[];
      const crowded = layouts.reduce((a, b) => (b.tabs.length > a.tabs.length ? b : a));
      return { tabs: crowded.tabs.length, paned: crowded.grid.paned.length };
    }),
  ).toEqual({ tabs: CROWDED_TAB_COUNT, paned: CROWDED_TAB_COUNT });
});

/** Each drawn body whose tile has a frame, with both boxes. A folded body draws nothing. */
const bodiesAndFrames = (page: Page) =>
  page.evaluate(() => {
    const box = (el: Element) => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    return [...document.querySelectorAll<HTMLElement>('[data-tile-body][data-tile-shown="true"]')]
      .filter((body) => body.style.display !== "none")
      .flatMap((body) => {
        const key = body.dataset.tileBody!;
        const frame = document.querySelector(`[data-tile-frame="${CSS.escape(key)}"]`);
        return frame ? [{ key, body: box(body), frame: box(frame) }] : [];
      });
  });

/** Whether `inner` lies within `outer`, give or take a pixel. */
const within = (
  inner: { left: number; top: number; right: number; bottom: number },
  outer: typeof inner,
) =>
  inner.left >= outer.left - 1 &&
  inner.top >= outer.top - 1 &&
  inner.right <= outer.right + 1 &&
  inner.bottom <= outer.bottom + 1;

test("every body draws within its tile's frame, at full width and with tiles under the floor @p0", async ({
  page,
}) => {
  await boot(page, "/?agents=team&tiles=on", { onlyActive: false, crowded: false });
  const { active } = await workspaces(page);
  await expect
    .poll(async () => (await bodiesAndFrames(page)).some((b) => b.key === active))
    .toBe(true);
  for (const { key, body, frame } of await bodiesAndFrames(page))
    expect(within(body, frame), `${key}: ${JSON.stringify({ body, frame })}`).toBe(true);

  // Too narrow for every tile at the floor: some fold, and those draw nothing.
  await page.setViewportSize({ width: 900, height: 700 });
  await expect
    .poll(async () => (await bodiesAndFrames(page)).length)
    .toBeLessThan((await workspaces(page)).open.length);
  for (const { key, body, frame } of await bodiesAndFrames(page))
    expect(within(body, frame), `${key}: ${JSON.stringify({ body, frame })}`).toBe(true);
});

test("a terminal shown as a tab is reached with the tab-cycle key @p0", async ({ page }) => {
  await boot(page, "/?agents=team&tiles=on", { onlyActive: true, crowded: false });
  const { active } = await workspaces(page);
  const tile = page.locator(`[data-tile-frame="${active}"]`);
  const shown = tile.locator('[data-testid^="terminal-grid-caption-status-"]');
  await expect(shown).toHaveCount(1);
  // The terminal after the shown one in the workspace's tab order.
  const next = await page.evaluate(
    ([shownId]) => {
      const layouts = Object.values(
        window.__stores!.useViewerStore.getState().terminalLayout.byKey,
      ) as { tabs: { id: string }[] }[];
      const ids = layouts.flatMap((l) => l.tabs.map((t) => t.id));
      return ids[(ids.indexOf(shownId) + 1) % ids.length];
    },
    [(await shown.getAttribute("data-testid"))!.replace("terminal-grid-caption-status-", "")],
  );
  await tile.click({ position: { x: 200, y: 150 } });
  await page.keyboard.press("ControlOrMeta+Shift+BracketRight");
  await expect(shown).toHaveAttribute("data-testid", `terminal-grid-caption-status-${next}`);
});
