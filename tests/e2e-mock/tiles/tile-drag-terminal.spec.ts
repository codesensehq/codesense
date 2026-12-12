// SPDX-License-Identifier: MIT
import {
  activeTeamKey,
  holdLayout,
  skipForemanLanding,
  slotShowsInItsProject,
  tilesFillWindow,
  writeLayout,
} from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

slotShowsInItsProject(test);
test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A terminal dragged into a tile in the app, with tiles on (`?tiles=on`): pressed by its tab
 * in its workspace's tile and dropped on another tile's edge, it leaves the strip for a tile of
 * its own with the same display and session, and the drop's Undo puts it in its workspace's
 * Hidden tabs. Dragged on from that tile by its tab, onto another tile, it keeps that display.
 * While it is dragged, the live drop zone outlines the space the drop takes: the half of the
 * target toward the edge, or the whole tile for a join.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SHELL = "demo-shell";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const STORE = "/src/shared/stores/viewer-store.ts";
const TREE: SavedNode = split("row", [leaf(CONTENT_WS), leaf(NOTES), leaf(INBOX)]);

/** The team's tree as the window holds it, serialized. */
const shownTree = (page: Page) =>
  page.evaluate(
    async ([store, teamKey]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      return JSON.stringify(useViewerStore.getState().foregroundLayout[teamKey]?.root ?? null);
    },
    [STORE, TEAM_KEY] as const,
  );
/** The tree's leaves this spec names, in order. */
const leavesOf = (tree: string) =>
  [...tree.matchAll(/"id":"([^"]+)"/g)]
    .map(([, id]) => id)
    .filter((id) => [CONTENT_WS, NOTES, SHELL, INBOX].includes(id));

/** Where the layout lists the shell: its workspace's strip, its Hidden tabs, or a tile. */
const listedIn = (page: Page) =>
  page.evaluate(
    async ([module, teamKey, ws, tabId]) => {
      const { selectWorkspaceKey, useViewerStore } = await import(/* @vite-ignore */ module);
      const s = useViewerStore.getState();
      const layout = s.terminalLayout.byKey[selectWorkspaceKey(s, teamKey, ws)] ?? {};
      const has = (tabs?: Array<{ id: string }>) => (tabs ?? []).some((t) => t.id === tabId);
      return { strip: has(layout.tabs), tray: has(layout.hiddenTabs), tile: has(layout.tiledTabs) };
    },
    [STORE, TEAM_KEY, CONTENT_WS, SHELL] as const,
  );

/** Every `.xterm` showing the shell's session. */
const shellDisplays = (page: Page) => page.locator(`[data-focus-pane="${SHELL}"] .xterm`);
const markDisplay = (page: Page) =>
  shellDisplays(page).evaluate((el) => {
    (window as unknown as { shellDisplay: Element }).shellDisplay = el;
  });
const sameDisplay = (page: Page) =>
  shellDisplays(page).evaluate(
    (el) => (window as unknown as { shellDisplay: Element }).shellDisplay === el,
  );

const boxOf = async (page: Page, selector: string) =>
  (await page.locator(selector).first().boundingBox())!;

type Box = { x: number; y: number; width: number; height: number };
/** The live drop zone's outline is the space the drop takes: the half of `tile` toward the
 *  live edge, or all of it for a join. Polled, as the outline slides between zones. */
async function expectLandingOver(page: Page, tile: Box, part: "bottom" | "whole") {
  const want =
    part === "bottom"
      ? { x: tile.x, y: tile.y + tile.height / 2, width: tile.width, height: tile.height / 2 }
      : tile;
  const live = page.locator('[data-tile-drag-layer] [data-drop-landing][data-live="true"]');
  await expect
    .poll(async () => {
      const got = await live.boundingBox();
      if (!got) return "no outline";
      const off = (["x", "y", "width", "height"] as const)
        .filter((k) => Math.abs(got[k] - want[k]) > 1.5)
        .map((k) => `${k} ${got[k]} vs ${want[k]}`);
      return off.length ? off.join(", ") : "on";
    })
    .toBe("on");
}

/** Presses at `from` and moves to `to` in steps, as a hand drags. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
}

/** The app on the team's three tiles, the window holding its layout, the shell's display
 *  marked. */
async function open(page: Page) {
  await page.setViewportSize({ width: 2400, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const s = window.__stores?.useViewerStore.getState();
        return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
      }),
    )
    .toBe(true);
  await tilesFillWindow(page);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, TREE);
  await expect
    .poll(async () => leavesOf(await shownTree(page)))
    .toEqual([CONTENT_WS, NOTES, INBOX]);
  await expect(shellDisplays(page)).toHaveCount(1);
  await markDisplay(page);
  expect(await listedIn(page)).toEqual({ strip: true, tray: false, tile: false });
}

/** Drags the shell by its tab in the workspace tile's bar onto the notes tile's bottom edge and
 *  drops it there: a split below, as the tiles are too narrow to halve across. */
async function dragShellBelowNotes(page: Page) {
  const tab = await boxOf(
    page,
    `[data-tile-body="${CONTENT_WS}"] [data-tile-tab="${SHELL}"] [role="tab"]`,
  );
  const notes = await boxOf(page, `[data-tile-body="${NOTES}"]`);
  const to = { x: notes.x + notes.width / 2, y: notes.y + notes.height - 8 };
  await drag(page, { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 }, to);
  await expect(page.locator('[data-tile-drag-layer] [data-drop-zone="bottom"]')).toHaveAttribute(
    "data-live",
    "true",
  );
  // The drop's outline is the bottom half of the notes tile (its frame, as the drag measures it).
  await expectLandingOver(
    page,
    await boxOf(page, `[data-tile-body="${NOTES}"] [data-tile-frame="${NOTES}"]`),
    "bottom",
  );
  await page.mouse.up();
}

test("a terminal dragged by its tab onto a tile's edge keeps its display and session @p1", async ({
  page,
}) => {
  await open(page);
  await dragShellBelowNotes(page);

  await expect.poll(() => listedIn(page)).toEqual({ strip: false, tray: false, tile: true });
  await expect
    .poll(async () => leavesOf(await shownTree(page)))
    .toEqual([CONTENT_WS, NOTES, SHELL, INBOX]);
  await expect(
    page.locator(`[data-tile-body="${SHELL}"] [data-focus-pane="${SHELL}"] .xterm`),
  ).toHaveCount(1);
  await expect(shellDisplays(page)).toHaveCount(1);
  expect(await sameDisplay(page)).toBe(true);
  await expect(page.getByTestId("status-line")).toContainText("Moved zsh to Notes, below");

  // Undo puts the layout back and the shell in its workspace's Hidden tabs, still running.
  await page.getByTestId("status-line").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => listedIn(page)).toEqual({ strip: false, tray: true, tile: false });
  await expect
    .poll(async () => leavesOf(await shownTree(page)))
    .toEqual([CONTENT_WS, NOTES, INBOX]);
});

test("a terminal in a tile, dragged by its tab onto another tile, keeps its display @p1", async ({
  page,
}) => {
  await open(page);
  await dragShellBelowNotes(page);
  await expect.poll(() => listedIn(page)).toEqual({ strip: false, tray: false, tile: true });
  expect(await sameDisplay(page)).toBe(true);

  const tab = await boxOf(
    page,
    `[data-tile-body="${SHELL}"] [data-tile-tab="${SHELL}"] [role="tab"]`,
  );
  const inbox = await boxOf(page, `[data-tile-body="${INBOX}"]`);
  const centre = { x: inbox.x + inbox.width / 2, y: inbox.y + inbox.height / 2 };
  await drag(page, { x: tab.x + tab.width / 2, y: tab.y + tab.height / 2 }, centre);
  await expect(page.locator('[data-tile-drag-layer] [data-drop-zone="center"]')).toHaveAttribute(
    "data-live",
    "true",
  );
  // Joining as a tab: the outline is the whole inbox tile, and says so.
  await expectLandingOver(
    page,
    await boxOf(page, `[data-tile-body="${INBOX}"] [data-tile-frame="${INBOX}"]`),
    "whole",
  );
  await expect(page.locator("[data-tile-drag-layer] [data-drop-landing]")).toHaveText(
    "Join as tab",
  );
  await page.mouse.up();

  // It joins the inbox's tile as its shown tab: its own tile closes, the display is the same.
  await expect
    .poll(async () => leavesOf(await shownTree(page)))
    .toEqual([CONTENT_WS, NOTES, INBOX]);
  await expect(
    page.locator(`[data-tile-body="${SHELL}"] [data-tile-frame="${INBOX}"]`),
  ).toHaveCount(1);
  await expect(shellDisplays(page)).toHaveCount(1);
  expect(await sameDisplay(page)).toBe(true);
  expect(await listedIn(page)).toEqual({ strip: false, tray: false, tile: true });
});
