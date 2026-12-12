// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { devices, expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { writeProbe } from "./fixtures/probe";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * The saved tile layouts (the old "Save as group…" layouts) become named workspaces in the app
 * with tiles on: the saved state hands its layouts over as a launch's load does, and each becomes
 * a closed workspace with the layout's name (a taken name gets " 2") whose tiles open in the
 * layout's order. The saved state keeps none of them after, and handing them over again makes
 * nothing twice. ⌃⌘1 switches nothing; ⌘1 still jumps.
 */

const ORG = "codesense/docs";
const TEAM = "getting-started";
const TEAM_KEY = `${ORG}:${TEAM}`;
const dashboardKey = (id: string) => `dashboard:team:${ORG}:${TEAM}/${id}`;
// Both engines run as a Mac's, so ⌃⌘ is a chord.
test.use({ userAgent: devices["Desktop Safari"].userAgent });

interface Layout {
  id: string;
  name: string;
  tree: unknown;
}

/** Hands `layouts` over as the saved state's load does, each with its tiles kept for its rail,
 *  and waits for the migration to flag the team. */
async function handOver(page: Page, layouts: Layout[]) {
  await page.evaluate(
    async ([teamKey, layouts]) => {
      const saved = await import(/* @vite-ignore */ "/src/features/viewer/lib/saved-layouts.ts");
      const viewer = await import(/* @vite-ignore */ "/src/shared/stores/viewer-store.ts");
      const tree = await import(/* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts");
      const store = window.__stores!.useViewerStore;
      store.setState((s) => ({
        foregroundLayoutByRail: {
          ...s.foregroundLayoutByRail,
          [teamKey]: Object.fromEntries(
            layouts.map((l) => [
              ` group:${l.id}`,
              viewer.defaultForegroundLayout({
                preset: "custom",
                root: tree.parseMosaicNode(l.tree),
              }),
            ]),
          ),
        },
      }));
      saved.loadSavedLayouts({
        [teamKey]: layouts.map((l) => ({ id: l.id, name: l.name, workspaceIds: [] })),
      });
    },
    [TEAM_KEY, layouts] as const,
  );
}

/** The named workspaces' records, as the Workspaces list reads them. */
const rows = (page: Page) =>
  page.evaluate(async () => {
    const named = await import(/* @vite-ignore */ "/src/shared/stores/named-workspaces.ts");
    return named
      .namedWorkspaceRows()
      .map((r: { id: string; name: string; open: boolean; tabs?: { keys: string[] } }) => ({
        id: r.id,
        name: r.name,
        open: r.open,
        tabs: r.tabs?.keys ?? [],
      }));
  });

/** What the saved state now holds of the layouts. */
const savedState = (page: Page) =>
  page.evaluate(async () => {
    await window.__stores!.useViewerStore.getState().flushPersist();
    const commands = await import(/* @vite-ignore */ "/src/tauri/commands.ts");
    const state = JSON.parse(await commands.loadAppState()) as {
      viewer: {
        namedGroupsByTeam?: Record<string, unknown>;
        layoutsMigrated?: Record<string, true>;
      };
    };
    return state.viewer;
  });

async function start(page: Page) {
  const run = randomUUID().slice(0, 8);
  const boards = ["a", "b", "c"].map((n) => `board-${run}-${n}`);
  for (const id of boards) await writeProbe(page, TEAM, id);
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  // The saved workspaces are read before a layout is made one.
  await page.evaluate(async () => {
    const app = await import(/* @vite-ignore */ "/src/features/viewer/lib/named-workspaces-app.ts");
    await app.whenSavedWorkspacesReady();
  });
  return { run, keys: boards.map(dashboardKey) };
}

test("each saved layout becomes a workspace with its name and its tiles in order @p0", async ({
  page,
}) => {
  const { run, keys } = await start(page);
  const [a, b, c] = keys;
  const name = `Morning ${run}`;
  // A workspace already has the second layout's name: both stay, the migrated one numbered.
  const clash = `Release ${run}`;
  await page.evaluate(async (clash) => {
    const named = await import(/* @vite-ignore */ "/src/shared/stores/named-workspaces.ts");
    named.createNamedWorkspace({ name: clash, createdBy: "person" });
  }, clash);
  await handOver(page, [
    { id: `g1-${run}`, name, tree: split("row", [leaf(c), split("column", [leaf(a), leaf(b)])]) },
    { id: `g2-${run}`, name: clash, tree: leaf(b) },
  ]);
  await expect
    .poll(async () => (await savedState(page)).layoutsMigrated?.[TEAM_KEY] ?? false)
    .toBe(true);

  const made = await rows(page);
  expect(made.filter((r) => r.name === name)).toEqual([
    expect.objectContaining({ open: false, tabs: [c, a, b] }),
  ]);
  expect(made.filter((r) => r.name === clash)).toHaveLength(1);
  expect(made.filter((r) => r.name === `${clash} 2`)).toEqual([
    expect.objectContaining({ tabs: [b] }),
  ]);
  expect((await savedState(page)).namedGroupsByTeam?.[TEAM_KEY] ?? null).toBeNull();

  // Opened, its tile shows the layout's tiles as its tabs, in the layout's order.
  const id = made.find((r) => r.name === name)!.id;
  await page.evaluate(
    async ([teamKey, id]) => {
      const app = await import(
        /* @vite-ignore */ "/src/features/viewer/lib/named-workspaces-app.ts"
      );
      await app.openSavedNamedWorkspace(teamKey, id, { spawn: false, keyboard: false });
    },
    [TEAM_KEY, id] as const,
  );
  await expect
    .poll(() =>
      page.evaluate(
        async ([teamKey, id]) => {
          const tabs = await import(/* @vite-ignore */ "/src/shared/stores/tile-cell-tabs.ts");
          return tabs.useTileCellTabs.getState().byTeam[teamKey]?.get(id)?.keys ?? [];
        },
        [TEAM_KEY, id] as const,
      ),
    )
    .toEqual([id, c, a, b]);

  // Handed over again (the team is flagged), nothing is made twice.
  await handOver(page, [{ id: `g1-${run}`, name, tree: leaf(a) }]);
  await page.waitForTimeout(300);
  expect((await rows(page)).filter((r) => r.name.startsWith(name))).toHaveLength(1);
});

test("⌃⌘1 switches nothing, and ⌘1 still jumps to the first workspace @p1", async ({ page }) => {
  await start(page);
  const names = ["One", "Two"];
  const ids = await page.evaluate(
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
  const active = () =>
    page.evaluate(
      (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey],
      TEAM_KEY,
    );
  await expect.poll(active).toBe(ids[1]);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+Meta+1");
  await page.waitForTimeout(300);
  expect(await active()).toBe(ids[1]);
  await expect(page.locator("[data-group-menu]")).toHaveCount(0);
  const order = await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().trayOrderByTeam[teamKey] ?? [],
    TEAM_KEY,
  );
  await page.keyboard.press("Meta+1");
  await expect.poll(active).toBe(order[0]);
});
