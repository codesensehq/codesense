// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Tiling basic 10, widened: a tiled workspace comes back exactly as the person left it. With
 * tiles on (`?tiles=on`), a named workspace shown among three other tiles, its tiles in a nested
 * arrangement, their sizes set by dragging dividers, a second terminal opened in the workspace and
 * its first tab shown, and the workspace focused. The tree, the sizes, each tile's shown tab and
 * the focused tile are the same (a) after the workspace is closed and reopened, (b) after another
 * workspace is switched to and back, (c) after the app reloads and it is reopened from the
 * Workspaces list, (c2) or reopened in full screen, its terminal taking the keyboard either way,
 * and (d) after an Arrange preset is picked and a divider dragged: the layout reads Custom, not the
 * preset, and stays so.
 *
 * What persists through the reload: the real app's own path. The team's layout group file
 * (`layout-store-client.ts`: tree, sizes, each tile's tabs, read back by `hydrateLayouts`),
 * `app-state.json` (the open workspaces and the active one) and the terminal host's layout (the
 * workspace's tabs and its active one). The mock mirrors each of those into `sessionStorage` with
 * `?persist=session`, so a reload reads them back the way a launch does.
 */

// The agents world's team, the one the app opens on.
const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const STORE = "/src/shared/stores/viewer-store.ts";
const FOCUS = "/src/shared/stores/tile-focus.ts";
const CELLS = "/src/shared/stores/tile-cell-tabs.ts";
const TABS = "/src/shared/tiling/tile-tabs.ts";
const CLIENT = "/src/shared/stores/layout-store-client.ts";
const NAMED_APP = "/src/features/viewer/lib/named-workspaces-app.ts";
const NAMED = "/src/shared/stores/named-workspaces.ts";
const URL = "/?agents=team&tiles=on&persist=session";

/** The layout as the person sees it: the tree with its sizes, the preset, each tile's tabs and
 *  the one it shows, the workspace's terminal tabs and its active one, the focused tile, and
 *  each tile body's box as a fraction of the tile host (the host's own width follows the window's
 *  chrome, such as the right rail; the tiles' shares of it are the layout). */
interface Shape {
  tree: unknown;
  preset: string | undefined;
  cells: Array<[string, string[], string]>;
  terminals: { tabs: string[]; active: string | null } | null;
  focused: string | null;
  boxes: Record<string, { x: number; y: number; width: number; height: number }>;
}

const loaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

const flush = (page: Page) =>
  page.evaluate(async (client) => {
    await (await import(/* @vite-ignore */ client)).flushGroupCommits();
  }, CLIENT);

/** The ids of the tiles the host draws now. */
const drawn = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-tile-body]")]
      .map((el) => el.dataset.tileBody!)
      .sort(),
  );

async function shapeOf(page: Page, ws: string): Promise<Shape> {
  return page.evaluate(
    async ([store, focus, cellsMod, tabsMod, teamKey, ws]) => {
      const viewer = await import(/* @vite-ignore */ store);
      const { useTileFocus, focusOfTeam } = await import(/* @vite-ignore */ focus);
      const { useTileCellTabs, cellsOfTeam } = await import(/* @vite-ignore */ cellsMod);
      const { tabsOf } = await import(/* @vite-ignore */ tabsMod);
      const s = window.__stores!.useViewerStore.getState();
      const root = viewer.selectForegroundTileRoot(s, teamKey);
      const tree = JSON.parse(JSON.stringify(root));
      const preset = viewer.activeForegroundLayout(s, teamKey)?.preset;
      const cellMap = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
      const cells = [...cellMap.keys()].sort().map((cell) => {
        const t = tabsOf(cellMap, cell);
        return [cell, [...t.keys], t.active] as [string, string[], string];
      });
      const layout = s.terminalLayout.byKey[viewer.selectWorkspaceKey(s, teamKey, ws)] as
        | { tabs: { id: string }[]; active?: string }
        | undefined;
      const terminals = layout
        ? { tabs: layout.tabs.map((t) => t.id), active: layout.active ?? null }
        : null;
      const focused = focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused;
      const boxes: Shape["boxes"] = {};
      const host = document.querySelector("[data-tile-host-mount]")!.getBoundingClientRect();
      for (const el of document.querySelectorAll<HTMLElement>("[data-tile-body]")) {
        const r = el.getBoundingClientRect();
        boxes[el.dataset.tileBody!] = {
          x: (r.x - host.x) / host.width,
          y: (r.y - host.y) / host.height,
          width: r.width / host.width,
          height: r.height / host.height,
        };
      }
      return { tree, preset, cells, terminals, focused, boxes };
    },
    [STORE, FOCUS, CELLS, TABS, TEAM_KEY, ws] as const,
  );
}

/** `tree` with every split's sizes rounded away, for a structure-only comparison. */
function structureOf(tree: unknown): unknown {
  if (!tree || typeof tree !== "object") return tree;
  const node = tree as { kind: string; children?: unknown[]; sizes?: number[] };
  if (node.kind !== "split") return tree;
  return { ...node, sizes: undefined, children: node.children?.map(structureOf) };
}

/** Every split's sizes, in tree order. */
function sizesOf(tree: unknown, out: number[][] = []): number[][] {
  if (!tree || typeof tree !== "object") return out;
  const node = tree as { kind: string; children?: unknown[]; sizes?: number[] };
  if (node.kind !== "split") return out;
  out.push(node.sizes ?? []);
  for (const child of node.children ?? []) sizesOf(child, out);
  return out;
}

/** `after` is `before` exactly: the same tree, its sizes within 0.5 points, the same shown tabs
 *  and focus, and each tile's box within 0.5% of the host. */
function expectSame(after: Shape, before: Shape, { preset = true } = {}) {
  expect(structureOf(after.tree)).toEqual(structureOf(before.tree));
  const was = sizesOf(before.tree);
  const now = sizesOf(after.tree);
  expect(now.length).toBe(was.length);
  now.forEach((sizes, i) => {
    expect(sizes.length).toBe(was[i].length);
    sizes.forEach((size, j) => expect(Math.abs(size - was[i][j])).toBeLessThanOrEqual(0.5));
  });
  if (preset) expect(after.preset).toBe(before.preset);
  expect(after.cells).toEqual(before.cells);
  expect(after.terminals).toEqual(before.terminals);
  expect(after.focused).toBe(before.focused);
  expect(Object.keys(after.boxes).sort()).toEqual(Object.keys(before.boxes).sort());
  for (const [id, box] of Object.entries(before.boxes)) {
    for (const k of ["x", "y", "width", "height"] as const) {
      expect(Math.abs(after.boxes[id][k] - box[k]), `${id} ${k}`).toBeLessThanOrEqual(0.005);
    }
  }
}

/** The workspace's shape is `before` once the host has placed the tiles' bodies. The host
 *  measures their rects as a changed tree commits and again from its resize observer when a cell
 *  settles in the next frame, so a read in between can find a body still at its pre-settle box. */
const expectSettled = (page: Page, ws: string, before: Shape) =>
  expect(async () => expectSame(await shapeOf(page, ws), before)).toPass({ timeout: 10_000 });

/** The divider hit strips on screen: vertical ones (between columns) and horizontal ones. */
async function dividers(page: Page) {
  const strips = await page.locator("[data-divider-hit]").evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }),
  );
  const vertical = strips.filter((s) => s.width < s.height).sort((a, b) => a.x - b.x);
  const horizontal = strips.filter((s) => s.width >= s.height).sort((a, b) => a.y - b.y);
  return { vertical, horizontal };
}

/** Drags a divider by `by` px along its axis, as a hand would, and lets the save land. */
async function dragDivider(
  page: Page,
  strip: { x: number; y: number; width: number; height: number },
  by: number,
) {
  const across = strip.width < strip.height;
  const x = across ? strip.x + strip.width / 2 : strip.x + strip.width / 4;
  const y = across ? strip.y + strip.height / 4 : strip.y + strip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(across ? x + by : x, across ? y : y + by, { steps: 6 });
  await page.mouse.up();
  await flush(page);
}

const frameOf = (page: Page, id: string) => page.locator(`[data-tile-frame="${id}"]`);
const barOf = (page: Page, id: string) =>
  page.locator(`[data-tile-frame="${id}"] > [data-testid="tile-tab-bar"]`);

/**
 * The app on the team with a saved named workspace "Release prep" among the content workspace,
 * Notes and the Inbox: the Notes and Inbox stacked between the other two, the dividers dragged to
 * custom sizes, a second terminal in the workspace with the first shown, the workspace focused.
 * Returns the workspace id and the shape to come back to.
 */
async function build(page: Page, { secondTerminal = true } = {}) {
  await page.setViewportSize({ width: 2000, height: 1000 });
  await page.goto(URL);
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => loaded(page), { timeout: 60_000 }).toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);

  const ws = (await page.evaluate(
    async ([app, named, teamKey]) => {
      const { newNamedWorkspace } = await import(/* @vite-ignore */ app);
      const { saveNamedWorkspace } = await import(/* @vite-ignore */ named);
      const id = (await newNamedWorkspace(teamKey, { name: "Release prep" })) as string;
      await saveNamedWorkspace(id);
      return id;
    },
    [NAMED_APP, NAMED, TEAM_KEY] as const,
  )) as string;
  expect(ws).toMatch(/^ws:/);
  await expect(barOf(page, ws).getByRole("tab")).toHaveCount(1);

  const tree: SavedNode = split("row", [
    leaf(CONTENT_WS),
    split("column", [leaf(NOTES), leaf(INBOX)]),
    leaf(ws),
  ]);
  await writeLayout(page, TEAM_KEY, tree);
  await expect
    .poll(() => drawn(page))
    .toEqual(expect.arrayContaining([CONTENT_WS, NOTES, INBOX, ws]));
  await expect(page.locator("[data-divider-hit]")).toHaveCount(3);

  // Custom sizes: the Notes/Inbox seam down, the workspace's seam left.
  let { vertical, horizontal } = await dividers(page);
  await dragDivider(page, horizontal[0], 140);
  ({ vertical, horizontal } = await dividers(page));
  await dragDivider(page, vertical[vertical.length - 1], -180);

  // A second terminal, then the first shown again (its press puts focus in the tile). Without
  // one, the first terminal's tab is pressed for the focus alone.
  const bar = barOf(page, ws);
  if (secondTerminal) {
    await bar.getByRole("button", { name: "New tab" }).click();
    await page.locator('[data-new-tab-row="Terminal"]').click();
    await expect(bar.getByRole("tab")).toHaveCount(2);
  }
  await bar.getByRole("tab").first().click();
  await expect(bar.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");

  // Its tab press put keyboard focus in the workspace's tile.
  await expect(frameOf(page, ws)).toHaveAttribute("data-tile-focused");
  await flush(page);
  const shape = await shapeOf(page, ws);
  expect(shape.terminals?.tabs).toHaveLength(secondTerminal ? 2 : 1);
  expect(shape.terminals?.active).toBe(shape.terminals?.tabs[0]);
  expect(shape.focused).toBe(ws);
  // The dragged sizes are custom, not a preset's even split.
  const [rowSizes] = sizesOf(shape.tree);
  expect(Math.max(...rowSizes) - Math.min(...rowSizes)).toBeGreaterThan(5);
  return { ws, shape };
}

const closeWorkspace = (page: Page, ws: string) =>
  page.evaluate(
    async ([app, teamKey, ws]) => {
      const { closeNamedWorkspaceTile } = await import(/* @vite-ignore */ app);
      await closeNamedWorkspaceTile(teamKey, ws);
    },
    [NAMED_APP, TEAM_KEY, ws] as const,
  );

const openWorkspace = (page: Page, ws: string) =>
  page.evaluate(
    async ([app, teamKey, ws]) => {
      const { openSavedNamedWorkspace } = await import(/* @vite-ignore */ app);
      await openSavedNamedWorkspace(teamKey, ws);
    },
    [NAMED_APP, TEAM_KEY, ws] as const,
  );

test.describe.configure({ timeout: 150_000 });

test("(a) closed and reopened, the workspace's tiles come back as they were @p0", async ({
  page,
}) => {
  const { ws, shape } = await build(page);
  await closeWorkspace(page, ws);
  await expect(frameOf(page, ws)).toHaveCount(0);
  await openWorkspace(page, ws);
  await expect(frameOf(page, ws)).toHaveCount(1);
  await flush(page);
  await expect.poll(async () => (await shapeOf(page, ws)).focused).toBe(ws);
  await expectSettled(page, ws, shape);
});

test("(b) switched away from and back to, the workspace's tiles are as they were @p0", async ({
  page,
}) => {
  const { ws, shape } = await build(page);
  await page.evaluate(
    ([teamKey, other]) =>
      window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, other),
    [TEAM_KEY, CONTENT_WS] as const,
  );
  await expect
    .poll(() =>
      page.evaluate((t) => window.__stores!.useViewerStore.getState().activeWorkspace[t], TEAM_KEY),
    )
    .toBe(CONTENT_WS);
  await openWorkspace(page, ws);
  await expect
    .poll(() =>
      page.evaluate((t) => window.__stores!.useViewerStore.getState().activeWorkspace[t], TEAM_KEY),
    )
    .toBe(ws);
  await flush(page);
  await expect.poll(async () => (await shapeOf(page, ws)).focused).toBe(ws);
  await expectSettled(page, ws, shape);
});

test("(c) after the app reloads, the workspace reopened comes back as it was @p0", async ({
  page,
}) => {
  const { ws, shape } = await build(page);
  await page.evaluate(() => window.__stores!.useViewerStore.getState().flushPersist());
  await page.reload();
  await expect.poll(() => loaded(page), { timeout: 60_000 }).toBe(true);
  // A relaunch leaves a named workspace closed (its record is kept, the viewer drops its row:
  // `loadMigration: "drop"`), so the person reopens it from the Workspaces list.
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toContain(NOTES);
  await expect(frameOf(page, ws)).toHaveCount(0);
  // Through the row's menu in the Workspaces list (the left nav, so out of full screen and back):
  // the menu handing focus back to its trigger must not keep it from the terminal.
  await page.getByRole("button", { name: "Back to bottom pane" }).click();
  await page.getByRole("radio", { name: "Workspaces" }).click();
  const list = page.getByRole("tree", { name: "Workspaces" });
  await list.getByRole("treeitem", { name: /^Release prep, saved, not open/ }).hover();
  await list.getByRole("button", { name: "More for Release prep" }).click();
  // "Open below", or "Open" while main's slot shows workspaces.
  await page.getByRole("menuitem", { name: /^Open( below)?$/ }).click();
  await expect(frameOf(page, ws)).toHaveCount(1);
  await expect(barOf(page, ws).getByRole("tab")).toHaveCount(2);
  // Keyboard focus is in the shown terminal, the first tab's, ready to type.
  const typing = page.locator(`[data-tile-body="${ws}"] [data-pane-active] .xterm textarea`);
  await expect(typing).toBeFocused();
  await expect.poll(async () => (await shapeOf(page, ws)).focused).toBe(ws);
  // Back to full screen, the boxes' frame, whose button takes focus; back in the tile, as in (d).
  await page.getByRole("button", { name: "Full screen" }).click();
  await barOf(page, ws).getByRole("tab").first().click();
  await expect(frameOf(page, ws)).toHaveAttribute("data-tile-focused");
  await flush(page);
  await expect.poll(async () => (await shapeOf(page, ws)).focused).toBe(ws);
  await expectSettled(page, ws, shape);
});

test("(c2) after the app reloads, the workspace reopened in full screen comes back as it was @p0", async ({
  page,
}) => {
  const { ws, shape } = await build(page);
  await page.evaluate(() => window.__stores!.useViewerStore.getState().flushPersist());
  await page.reload();
  await expect.poll(() => loaded(page), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => drawn(page), { timeout: 30_000 }).toContain(NOTES);
  await expect(frameOf(page, ws)).toHaveCount(0);
  // Reopened in full screen, its tile mounting with its tabs put back after the request.
  await openWorkspace(page, ws);
  await expect(frameOf(page, ws)).toHaveCount(1);
  await expect(barOf(page, ws).getByRole("tab")).toHaveCount(2);
  // Keyboard focus is in the shown terminal, the first tab's, ready to type.
  const typing = page.locator(`[data-tile-body="${ws}"] [data-pane-active] .xterm textarea`);
  await expect(typing).toBeFocused();
  await expect(frameOf(page, ws)).toHaveAttribute("data-tile-focused");
  await flush(page);
  await expect.poll(async () => (await shapeOf(page, ws)).focused).toBe(ws);
  await expectSettled(page, ws, shape);
});

test("(d) an Arrange preset then a dragged divider reads Custom and stays so @p0", async ({
  page,
}) => {
  // One terminal in the focused workspace, so the layout control is Arrange ▾ over the tiles.
  const { ws } = await build(page, { secondTerminal: false });
  const control = page.getByTestId("tile-arrange");
  const label = page.getByTestId("tile-arrange-label");
  await expect(label).toHaveText("Arrange: Custom");
  await control.click();
  await page.getByRole("menuitemradio", { name: "Grid" }).click();
  await expect(label).toHaveText("Arrange: Grid");
  await flush(page);
  const gridded = await shapeOf(page, ws);
  expect(gridded.preset).toBe("grid");

  const { vertical } = await dividers(page);
  await dragDivider(page, vertical[0], 120);
  await expect(label).toHaveText("Arrange: Custom");
  // The menu handed focus back to Arrange ▾; back in the workspace's tile, as the person would be.
  await barOf(page, ws).getByRole("tab").first().click();
  await expect(frameOf(page, ws)).toHaveAttribute("data-tile-focused");
  await flush(page);
  const custom = await shapeOf(page, ws);
  expect(custom.preset).toBe("custom");
  expect(structureOf(custom.tree)).toEqual(structureOf(gridded.tree));
  expect(sizesOf(custom.tree)).not.toEqual(sizesOf(gridded.tree));

  // It stays Custom with its dragged sizes through a close and reopen of the workspace.
  await closeWorkspace(page, ws);
  await expect(frameOf(page, ws)).toHaveCount(0);
  await openWorkspace(page, ws);
  await expect(frameOf(page, ws)).toHaveCount(1);
  await flush(page);
  await expect(label).toHaveText("Arrange: Custom");
  await expectSettled(page, ws, custom);
});
