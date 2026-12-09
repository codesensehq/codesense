// SPDX-License-Identifier: MIT
import { activeTeamKey, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

/**
 * A workspace opened from the left nav's Workspaces list leaves a hidden bottom pane hidden and
 * shows every one of its tiles. That holds for a pane hidden by a first run's default that nobody
 * has toggled yet as for one the person hid, and for a workspace that is open but not focused, one
 * that is closed, and one that another area shows with tiles of its own: that one stays there
 * with all of them, never folded into one tile in main.
 */

const TEAM_KEY = "acme/widgets:default";
const NAMED_APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const NAMED = "/src/shared/stores/named-workspaces.ts";
const SLOTS = "/src/features/shell/slots/slot-areas.ts";
const PANES = "/src/features/shell/lib/global-panes.ts";
const RIGHT = "right";
// The world with no workspace open at launch: its team.
const DOCS_TEAM = "codesense/docs:getting-started";

/** The bottom pane, as the toggle and the store read it. */
const bottom = (page: Page) =>
  page.evaluate(async (panes) => {
    const { globalPaneState } = await import(/* @vite-ignore */ panes);
    return globalPaneState("bottom") as string;
  }, PANES);

const active = (page: Page, teamKey = TEAM_KEY) =>
  page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] ?? null,
    teamKey,
  );

/** The ids of the tile bodies drawn on screen now. */
const drawn = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-tile-body]")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      })
      .map((el) => el.dataset.tileBody!),
  );

/** A saved workspace named `name`, open (focused) or closed; returns its id. */
const saved = (page: Page, name: string, open: boolean, teamKey = TEAM_KEY) =>
  page.evaluate(
    async ([app, named, teamKey, name, open]) => {
      if (open) {
        const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
        return (await newNamedWorkspace(teamKey, { name })) as string;
      }
      const m = await import(/* @vite-ignore */ named);
      const id = m.createNamedWorkspace({ name, createdBy: "person" }) as string;
      m.closeNamedWorkspace(id);
      return id;
    },
    [NAMED_APP, NAMED, teamKey, name, open] as const,
  );

const hideBottom = (page: Page) =>
  page.evaluate(
    async ([panes, teamKey]) => {
      const { globalPaneState, toggleGlobalPane } = await import(/* @vite-ignore */ panes);
      if (globalPaneState("bottom") !== "hidden") toggleGlobalPane("bottom", teamKey);
    },
    [PANES, TEAM_KEY] as const,
  );

/** Clicks workspace `id`'s row in the left nav's Workspaces list. */
async function clickRow(page: Page, id: string) {
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByTestId("workspaces-list").locator("visible=true");
  await list.locator(`[data-workspace-row='${id}'] button[data-tree-nav]`).first().click();
}

async function launch(page: Page, url = "/?agents=team&tiles=on", teamKey = TEAM_KEY) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto(url);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(teamKey);
}

test.describe.configure({ timeout: 150_000 });

test("a pane hidden by the first run's default stays hidden through a nav click @p0", async ({
  page,
}) => {
  await skipForemanLanding(page);
  // No workspace open at launch, so the first run settles the pane hidden and nobody toggles it.
  await launch(page, "/?tiles=on", DOCS_TEAM);
  expect(
    await page.evaluate(
      (t) => window.__stores!.useViewerStore.getState().workspaces[t] ?? [],
      DOCS_TEAM,
    ),
  ).toEqual([]);
  await expect.poll(() => bottom(page), { timeout: 30_000 }).toBe("hidden");
  const id = await saved(page, "Alpha", false, DOCS_TEAM);

  await clickRow(page, id);
  await expect.poll(() => active(page, DOCS_TEAM)).toBe(id);
  // Long enough for an open's late effects to land.
  await page.waitForTimeout(1500);
  expect(await bottom(page)).toBe("hidden");
});

for (const which of ["open but not focused", "closed"] as const) {
  test(`a hidden pane stays hidden when a nav click opens a workspace ${which} @p0`, async ({
    page,
  }) => {
    await skipForemanLanding(page);
    await launch(page);
    const id = await saved(page, "Alpha", which !== "closed");
    await saved(page, "Beta", true);
    await expect.poll(() => active(page)).toBe("ws:beta");
    await hideBottom(page);
    expect(await bottom(page)).toBe("hidden");

    await clickRow(page, id);
    await expect.poll(() => active(page)).toBe(id);
    await page.waitForTimeout(1500);
    expect(await bottom(page)).toBe("hidden");
  });
}

test("a workspace another area shows keeps every tile there through a nav click @p0", async ({
  page,
}) => {
  await skipForemanLanding(page);
  await page.addInitScript(() => {
    localStorage.setItem("mock.tilesBottomSlot", "on");
    localStorage.setItem("mock.tilesRightSlot", "on");
  });
  await launch(page);
  const id = await saved(page, "Alpha", true);
  await saved(page, "Beta", true);
  await expect.poll(() => active(page)).toBe("ws:beta");

  // Right shows, as ⌘J shows it.
  await page.evaluate(
    async ([panes, teamKey]) => {
      const { globalPaneState, toggleGlobalPane } = await import(/* @vite-ignore */ panes);
      if (globalPaneState("right") === "hidden") toggleGlobalPane("right", teamKey);
    },
    [PANES, TEAM_KEY] as const,
  );
  // Alpha shows in right with two tiles of its own: its terminal and the scratch notes.
  const key = await page.evaluate(
    async ([slots, teamKey, id, area]) => {
      const m = await import(/* @vite-ignore */ slots);
      const key = m.workspaceScopeOf(teamKey, id) as string;
      m.sendWorkspaceToArea(key, area);
      return key;
    },
    [SLOTS, TEAM_KEY, id, RIGHT] as const,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (key) => key in window.__stores!.useViewerStore.getState().workspaceTileLayout,
        key,
      ),
    )
    .toBe(true);
  const tree = {
    kind: "split",
    axis: "row",
    children: [
      { kind: "leaf", id },
      { kind: "leaf", id: "notes:scratch" },
    ],
    sizes: [50, 50],
  };
  await page.evaluate(
    ([key, tree]) =>
      window
        .__stores!.useViewerStore.getState()
        .commitWorkspaceTileTree(key, tree as never, { gesture: "tile.resize" } as never),
    [key, tree] as const,
  );
  await expect.poll(() => drawn(page)).toEqual(expect.arrayContaining([id, "notes:scratch"]));
  await hideBottom(page);

  await clickRow(page, id);
  // Right, which shows it, takes focus.
  await expect
    .poll(() =>
      page.evaluate(async (slots) => {
        const { useSlotAreas } = await import(/* @vite-ignore */ slots);
        return useSlotAreas.getState().focused as string | null;
      }, SLOTS),
    )
    .toBe(RIGHT);
  await page.waitForTimeout(1500);
  // Still in right, with its tree whole and both tiles on screen; the bottom pane untouched.
  expect(
    await page.evaluate(
      (key) => window.__stores!.useViewerStore.getState().workspaceTileLayout[key],
      key,
    ),
  ).toEqual(tree);
  expect(await drawn(page)).toEqual(expect.arrayContaining([id, "notes:scratch"]));
  expect(await bottom(page)).toBe("hidden");
});
