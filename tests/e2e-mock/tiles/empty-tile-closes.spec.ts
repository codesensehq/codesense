// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

/**
 * A workspace tile its last terminal left closes, with tiles on (`?tiles=on`), whichever way the
 * terminal went: the tab's ×, an agent's `close_terminal_tab` (the host drops the tab), a clean
 * exit, or a failed process and the ended bar's Close. The workspace stays open in the strip, the
 * tile beside it stays and takes the focus the person had in the closing tile, focus elsewhere is
 * left alone, and ⇧⌘T brings the closed tile back with the tab it kept.
 */

// The agents world's team, its content workspace and its empty scratch workspace.
const TEAM_KEY = "acme/widgets:default";
const CONTENT = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const SCRATCH = `${CONTENT}/scratch`;
// The login story: its lead and the four tabs beside it.
const STORY = "BUG-142";
// Its plain shell, and the agents beside it (the lead's chat lies over its CLI, so the shell is
// the tab whose ended bar the test reaches).
const SHELL = "sess-login-shell";
const AGENTS = ["sess-login-lead", "sess-login-repro", "sess-login-dev", "sess-login-qa"];

type MockWindow = Window & {
  __mockTerminalEnd: (session: string) => void;
  __mockTerminalExit: (session: string, code: number) => void;
};

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

const body = (page: Page, id: string) => page.locator(`[data-tile-body="${id}"]`);
/** The tile on screen for `id`: a closed tile's body may stay mounted a while, kept alive, so
 *  what a tile is on screen is its shown body. */
const tile = (page: Page, id: string) =>
  page.locator(`[data-tile-body="${id}"][data-tile-shown="true"]`);

/** The team's open workspaces, by id. */
const openWorkspaces = (page: Page) =>
  page.evaluate(
    (teamKey) =>
      (window.__stores!.useViewerStore.getState().workspaces[teamKey] ?? []).map((w) => w.id),
    TEAM_KEY,
  );

/** The leaves of the team's tiles on screen. */
const tileLeaves = (page: Page) =>
  page.evaluate(async (teamKey) => {
    const viewer = "/src/shared/stores/viewer-store.ts";
    const { selectForegroundTileRoot } = await import(/* @vite-ignore */ viewer);
    const { leafWorkspaceIds } = await import(
      /* @vite-ignore */ "/src/shared/tiling/mosaic-tree.ts"
    );
    return leafWorkspaceIds(
      selectForegroundTileRoot(window.__stores!.useViewerStore.getState(), teamKey),
    ) as string[];
  }, TEAM_KEY);

/** ⇧⌘T: runs Reopen Closed Tab's registered action (a synthetic key press reaches no shortcut
 *  listener here). */
const reopenClosed = (page: Page) =>
  page.evaluate(async () => {
    const registry = "/src/shared/lib/shortcuts/registry.ts";
    const { findShortcutAction } = await import(/* @vite-ignore */ registry);
    await findShortcutAction("viewer.reopen-closed-tab")?.run();
  });

/** The team's active workspace: the one the focus cascade lands its terminal focus in. */
const activeWorkspace = (page: Page) =>
  page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().activeWorkspace[teamKey] ?? null,
    TEAM_KEY,
  );

/** The tile whose body holds keyboard focus, or null. */
const focusedTile = (page: Page) =>
  page.evaluate(
    () =>
      document.activeElement?.closest("[data-tile-body]")?.getAttribute("data-tile-body") ?? null,
  );

/** Opens the app on the team with `tree` on screen. */
async function openTiles(page: Page, tree: SavedNode) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  await page.evaluate(
    ([teamKey, tree]) =>
      window
        .__stores!.useViewerStore.getState()
        .commitForegroundTileTree(teamKey, tree as never, { gesture: "tile.open" }),
    [TEAM_KEY, tree] as const,
  );
}

/** Opens one shell in the scratch workspace and returns its session. */
const openScratchShell = (page: Page) =>
  page.evaluate(
    async ([teamKey, ws]) => {
      const { createTerminalTab } = await import(
        /* @vite-ignore */ "/src/shared/stores/viewer-store.ts"
      );
      const tab = createTerminalTab();
      await window.__stores!.useViewerStore.getState().addTerminalTab(teamKey, tab, ws);
      return tab.sessionId as string;
    },
    [TEAM_KEY, SCRATCH] as const,
  );

/** The scratch workspace beside the content one, with one shell in it. */
async function openScratchBeside(page: Page) {
  await openTiles(page, split("row", [leaf(CONTENT), leaf(SCRATCH)]));
  const session = await openScratchShell(page);
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(1);
  await expect(tile(page, CONTENT)).toHaveCount(1);
  return session;
}

/** The scratch tile is gone and the content tile stays; the workspace itself is still open. */
async function expectScratchClosed(page: Page) {
  await expect(tile(page, SCRATCH)).toHaveCount(0);
  await expect(tile(page, CONTENT)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([CONTENT]);
  expect(await openWorkspaces(page)).toContain(SCRATCH);
}

test("the × on a tile's only tab closes the tile, focus going to the tile beside @p0", async ({
  page,
}) => {
  await openScratchBeside(page);
  const scratch = body(page, SCRATCH);
  await scratch.getByRole("tab").click();
  await scratch.getByRole("button", { name: /^Close / }).click();
  await expectScratchClosed(page);
  // Focus goes to the tile beside: the content workspace is the active one, and nothing in the
  // closed tile keeps it (the mock's terminals have no textarea for the cascade to land in).
  await expect.poll(() => activeWorkspace(page)).toBe(CONTENT);
  expect(await focusedTile(page)).not.toBe(SCRATCH);
});

test("an agent's close_terminal_tab on a tile's only tab closes the tile and steals no focus @p0", async ({
  page,
}) => {
  const session = await openScratchBeside(page);
  // The person is typing outside the tiles.
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "focus-keeper";
    input.setAttribute("aria-label", "focus keeper");
    document.body.append(input);
    input.focus();
  });
  await page.evaluate((s) => (window as unknown as MockWindow).__mockTerminalEnd(s), session);
  await expectScratchClosed(page);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("focus-keeper");
});

/** The story tile beside the content one, with its shell as its only tab. */
async function openStoryWithShellOnly(page: Page) {
  await openTiles(page, split("row", [leaf(CONTENT), leaf(STORY)]));
  const story = body(page, STORY);
  await expect(story.getByRole("tab")).toHaveCount(5);
  // The shell alone in its tile: the four agents end, and the tile stays.
  await page.evaluate(
    (sessions) => sessions.forEach((s) => (window as unknown as MockWindow).__mockTerminalEnd(s)),
    AGENTS,
  );
  await expect(story.getByRole("tab")).toHaveCount(1);
  await expect(tile(page, STORY)).toHaveCount(1);
  return story;
}

test("a story tile whose last process failed keeps its ended bar, and closes on its Close @p0", async ({
  page,
}) => {
  const story = await openStoryWithShellOnly(page);
  await page.evaluate((s) => (window as unknown as MockWindow).__mockTerminalExit(s, 1), SHELL);
  const close = story.getByTestId("terminal-ended-close");
  await expect(close).toBeVisible();
  // The failure stays on screen until the person closes it.
  await page.waitForTimeout(500);
  await expect(tile(page, STORY)).toHaveCount(1);
  await close.click();
  await expect(tile(page, STORY)).toHaveCount(0);
  await expect(tile(page, CONTENT)).toHaveCount(1);
  expect(await openWorkspaces(page)).toContain(STORY);
});

test("a story tile whose last process exited cleanly closes, and ⇧⌘T brings it back with its tab @p0", async ({
  page,
}) => {
  const story = await openStoryWithShellOnly(page);
  await page.evaluate((s) => (window as unknown as MockWindow).__mockTerminalExit(s, 0), SHELL);
  await expect(tile(page, STORY)).toHaveCount(0);
  expect(await tileLeaves(page)).toEqual([CONTENT]);
  expect(await openWorkspaces(page)).toContain(STORY);
  // One ⇧⌘T: the tile is back where it was, its exited tab still in it.
  await reopenClosed(page);
  await expect(tile(page, STORY)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([CONTENT, STORY]);
  await expect(story.getByRole("tab")).toHaveCount(1);
  await expect(story.getByTestId("terminal-ended-close")).toBeVisible();
});
