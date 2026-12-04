// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Open in New Window from the webview's side, with tiles on (`?tiles=on`). The mock has no window
 * registry: its `window_open` answers what `?windowOpen=<answer>` names and keeps each call's
 * arguments (`src/app/mock/handlers/window-open.ts`). A saved group holding one shell tile shows;
 * the Group menu's row and the palette's row each ask for that group's file once, `{opened}` and
 * `{focused}` toast nothing, `{refused}` shows the dirty text and `{timedOut}` the couldn't-open
 * text.
 */

// The agents world's team, the mock's own context repo.
const TEAM_KEY = "acme/widgets:default";
const FIXTURES = "/src/app/mock/fixtures.ts";
const GROUP = "Morning triage";

/** Saves the fixture's group, its one shell tile as its tiles, and shows it; returns the file
 *  `window_open` should name. */
const showFixtureGroup = (page: Page) =>
  page.evaluate(
    async ([fixtures, teamKey]) => {
      const { WINDOW_OPEN_GROUP } = await import(/* @vite-ignore */ fixtures);
      const viewer = await import(/* @vite-ignore */ "/src/shared/stores/viewer-store.ts");
      const tree = await import(/* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts");
      const client = await import(/* @vite-ignore */ "/src/shared/stores/layout-store-client.ts");
      const menu = await import(/* @vite-ignore */ "/src/features/viewer/lib/group-menu.ts");
      const store = window.__stores!.useViewerStore;
      const id = crypto.randomUUID();
      const groups = store.getState().namedGroupsByTeam[teamKey] ?? [];
      store
        .getState()
        .setNamedGroups(teamKey, [
          ...groups,
          { id, name: WINDOW_OPEN_GROUP.name, workspaceIds: [] },
        ]);
      const rail = ` group:${id}`;
      const layout = viewer.defaultForegroundLayout({
        preset: "custom",
        root: tree.parseMosaicNode({ kind: "leaf", id: WINDOW_OPEN_GROUP.tile }),
      });
      store.setState((s) => ({
        foregroundLayoutByRail: {
          ...s.foregroundLayoutByRail,
          [teamKey]: { ...s.foregroundLayoutByRail[teamKey], [rail]: layout },
        },
      }));
      await menu.switchToGroup(teamKey, id);
      const { org, file } = await client.layoutFileRef({
        kind: "foreground",
        teamKey,
        railKey: rail,
      });
      return { repo: org as string, layoutRef: file.id as string, name: WINDOW_OPEN_GROUP.name };
    },
    [FIXTURES, TEAM_KEY] as const,
  );

const opens = (page: Page) =>
  page.evaluate(() => [...((window as { __mockWindowOpens?: unknown[] }).__mockWindowOpens ?? [])]);

async function openApp(page: Page, answer: string) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(`/?agents=team&tiles=on&windowOpen=${answer}`);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect(page.getByRole("navigation", { name: "Open work" })).toBeVisible();
  const file = await showFixtureGroup(page);
  await expect(page.getByRole("button", { name: `Group menu, Group: ${GROUP}` })).toBeVisible();
  return file;
}

async function fromMenu(page: Page) {
  await page.locator("[data-group-menu]").click();
  const menu = page.getByRole("menu", { name: "Group menu" });
  await menu.getByRole("menuitem", { name: "Open in New Window" }).click();
}

async function fromPalette(page: Page) {
  await page.evaluate(() => window.__stores!.useUiStore.setState({ commandPaletteOpen: true }));
  await page.getByRole("option", { name: new RegExp(`^Open ${GROUP} in New Window`) }).click();
}

// The world's own toasts (a file listing the mock can't serve) are not this feature's.
const OURS = /couldn’t open in a new window|unsaved edit|already moving/;
const toasts = (page: Page) => page.locator("[data-sonner-toast]").filter({ hasText: OURS });

for (const answer of ["opened", "focused"]) {
  test(`each row asks for the group's file once; {${answer}} toasts nothing @p1`, async ({
    page,
  }) => {
    const file = await openApp(page, answer);
    await fromMenu(page);
    await expect.poll(() => opens(page)).toEqual([file]);
    await fromPalette(page);
    await expect.poll(() => opens(page)).toEqual([file, file]);
    await page.waitForTimeout(300);
    await expect(toasts(page)).toHaveCount(0);
  });
}

test("{refused} shows the dirty text @p1", async ({ page }) => {
  await openApp(page, "refused");
  await fromMenu(page);
  await expect(toasts(page)).toContainText(
    "content has an unsaved edit; finish or discard it first",
  );
  await expect(toasts(page)).toHaveCount(1);
});

test("{timedOut} shows the couldn't open text @p1", async ({ page }) => {
  await openApp(page, "timedOut");
  await fromPalette(page);
  await expect(toasts(page)).toContainText(`${GROUP} couldn’t open in a new window`);
  await expect(toasts(page)).toHaveCount(1);
});
