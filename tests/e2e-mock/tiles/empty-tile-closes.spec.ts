// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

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
  // The bar measures its tabs: those that don't fit fold into "+N", so the five are the ones shown
  // and the ones listed.
  await expect
    .poll(async () => {
      const shown = await story.getByRole("tab").count();
      const more = await story
        .getByRole("button", { name: /^\d+ more tabs/ })
        .getAttribute("aria-label", { timeout: 500 })
        .catch(() => null);
      return shown + Number(more?.match(/^(\d+) more/)?.[1] ?? 0);
    })
    .toBe(5);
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

/** ⌥⌘Z: one layout undo of the team's tiles. */
const undoLayout = (page: Page) =>
  page.evaluate(async (teamKey) => {
    const keys = "/src/features/viewer/lib/tile-key-actions.ts";
    const { undoTileLayout } = await import(/* @vite-ignore */ keys);
    return undoTileLayout(teamKey) as boolean;
  }, TEAM_KEY);

/** The width each tile on screen takes, by id. */
const widths = (page: Page, ids: string[]) =>
  Promise.all(ids.map(async (id) => (await tile(page, id).boundingBox())?.width ?? 0));

/** The scratch tile's shell ended by its ×. */
async function endScratchByX(page: Page) {
  const scratch = body(page, SCRATCH);
  await scratch.getByRole("tab").click();
  await scratch.getByRole("button", { name: /^Close / }).click();
}

test("an agent's close_terminal_tab while the person types in another tile leaves their focus there @p0", async ({
  page,
}) => {
  const session = await openScratchBeside(page);
  // The person is typing in the content tile.
  await body(page, CONTENT).evaluate((el) => {
    const input = document.createElement("input");
    input.id = "typing-in-content";
    input.setAttribute("aria-label", "typing in content");
    el.append(input);
    input.focus();
  });
  await page.evaluate((s) => (window as unknown as MockWindow).__mockTerminalEnd(s), session);
  await expectScratchClosed(page);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("typing-in-content");
});

test("closing the middle of three tiles leaves the two beside it filling the row @p0", async ({
  page,
}) => {
  await openTiles(page, split("row", [leaf(CONTENT), leaf(SCRATCH), leaf(STORY)]));
  await openScratchShell(page);
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(1);
  const before = (await widths(page, [CONTENT, SCRATCH, STORY])).reduce((a, b) => a + b, 0);
  await endScratchByX(page);
  await expect(tile(page, SCRATCH)).toHaveCount(0);
  expect(await tileLeaves(page)).toEqual([CONTENT, STORY]);
  await expect
    .poll(async () => (await widths(page, [CONTENT, STORY])).reduce((a, b) => a + b, 0))
    .toBeGreaterThan(before * 0.97);
});

test("the × then one ⇧⌘T brings back the tile with a live shell @p0", async ({ page }) => {
  await openScratchBeside(page);
  await endScratchByX(page);
  await expectScratchClosed(page);
  await reopenClosed(page);
  await expect(tile(page, SCRATCH)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([CONTENT, SCRATCH]);
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(1);
  await expect(body(page, SCRATCH).getByTestId("terminal-ended-close")).toHaveCount(0);
  await expect(body(page, SCRATCH).getByTestId("workspace-terminal-empty")).toHaveCount(0);
});

test("the × then one undo brings back the tile with a live shell, its workspace active again @p0", async ({
  page,
}) => {
  await openScratchBeside(page);
  await page.evaluate(
    ([teamKey, ws]) => window.__stores!.useViewerStore.getState().switchWorkspace(teamKey, ws),
    [TEAM_KEY, SCRATCH] as const,
  );
  await endScratchByX(page);
  await expectScratchClosed(page);
  await expect.poll(() => activeWorkspace(page)).toBe(CONTENT);
  expect(await undoLayout(page)).toBe(true);
  await expect(tile(page, SCRATCH)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([CONTENT, SCRATCH]);
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(1);
  await expect.poll(() => activeWorkspace(page)).toBe(SCRATCH);
});

test("a story tile whose last process exited cleanly comes back with that tab on one undo @p0", async ({
  page,
}) => {
  const story = await openStoryWithShellOnly(page);
  await page.evaluate((s) => (window as unknown as MockWindow).__mockTerminalExit(s, 0), SHELL);
  await expect(tile(page, STORY)).toHaveCount(0);
  expect(await undoLayout(page)).toBe(true);
  await expect(tile(page, STORY)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([CONTENT, STORY]);
  await expect(story.getByRole("tab")).toHaveCount(1);
  await expect(story.getByTestId("terminal-ended-close")).toBeVisible();
});

test("the only tile stays on its empty body after its last tab ends @p0", async ({ page }) => {
  await openTiles(page, leaf(SCRATCH));
  // The one workspace on screen is the active one: switched to, then alone in the tree.
  await page.evaluate(
    ([teamKey, ws]) => {
      const store = window.__stores!.useViewerStore.getState();
      store.switchWorkspace(teamKey, ws);
      store.commitForegroundTileTree(teamKey, { kind: "leaf", id: ws } as never, {
        gesture: "tile.open",
      });
    },
    [TEAM_KEY, SCRATCH] as const,
  );
  expect(await tileLeaves(page)).toEqual([SCRATCH]);
  await openScratchShell(page);
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(1);
  await endScratchByX(page);
  await expect(body(page, SCRATCH).getByTestId("workspace-terminal-empty")).toBeVisible();
  await expect(tile(page, SCRATCH)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([SCRATCH]);
  // No fresh shell took its place.
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(0);
});

test("a story tile before its lead starts stays on its empty body @p0", async ({ page }) => {
  const NEW_STORY = "BUG-160";
  await openTiles(page, split("row", [leaf(CONTENT), leaf(SCRATCH), leaf(NEW_STORY)]));
  // A story opened with no terminal yet: its lead has not started.
  await page.evaluate(
    ([teamKey, id]) => {
      const store = window.__stores!.useViewerStore;
      const workspaces = store.getState().workspaces[teamKey] ?? [];
      store.setState({
        workspaces: {
          ...store.getState().workspaces,
          [teamKey]: [
            ...workspaces,
            {
              id,
              kind: "story",
              cwd: `/mock/worktrees/${id}`,
              status: "ready",
              storyId: id,
              storyTitle: "Not started",
              storyStatus: "ready-for-dev",
            } as never,
          ],
        },
      });
    },
    [TEAM_KEY, NEW_STORY] as const,
  );
  await openScratchShell(page);
  await expect(body(page, SCRATCH).getByRole("tab")).toHaveCount(1);
  const story = tile(page, NEW_STORY);
  await expect(story.getByTestId("workspace-terminal-empty")).toBeVisible();
  // Another tile's last tab ends, and the rule runs: the never-used story tile stays.
  await endScratchByX(page);
  await expect(tile(page, SCRATCH)).toHaveCount(0);
  expect(await tileLeaves(page)).toEqual([CONTENT, NEW_STORY]);
  await expect(story.getByTestId("workspace-terminal-empty")).toBeVisible();
  await expect(story.getByTestId("workspace-terminal-empty-start-agent")).toBeEnabled();
});

/** The scratch workspace, never used, beside the content one. */
async function openEmptyScratchBeside(page: Page) {
  await openTiles(page, split("row", [leaf(CONTENT), leaf(SCRATCH)]));
  await expect(tile(page, SCRATCH).getByTestId("workspace-terminal-empty")).toBeVisible();
  await expect(tile(page, SCRATCH).getByRole("tab")).toHaveCount(0);
}

test("the × on an empty-from-start tile closes it, and ⇧⌘T brings it back @p0", async ({
  page,
}) => {
  await openEmptyScratchBeside(page);
  await tile(page, SCRATCH).getByTestId("workspace-tile-close").click();
  await expectScratchClosed(page);
  await reopenClosed(page);
  await expect(tile(page, SCRATCH)).toHaveCount(1);
  expect(await tileLeaves(page)).toEqual([CONTENT, SCRATCH]);
});

test("⌘W with focus in an empty tile closes it @p0", async ({ page }) => {
  await openEmptyScratchBeside(page);
  await tile(page, SCRATCH).getByTestId("workspace-terminal-empty-new").focus();
  const closed = await page.evaluate(async () => {
    const { closeFocusedTab } = await import(
      /* @vite-ignore */ "/src/features/viewer/lib/tile-key-actions.ts"
    );
    return closeFocusedTab() as boolean;
  });
  expect(closed).toBe(true);
  await expectScratchClosed(page);
});

test("the only tile, empty, has no × @p0", async ({ page }) => {
  await openTiles(page, leaf(SCRATCH));
  await page.evaluate(
    ([teamKey, ws]) => {
      const store = window.__stores!.useViewerStore.getState();
      store.switchWorkspace(teamKey, ws);
      store.commitForegroundTileTree(teamKey, { kind: "leaf", id: ws } as never, {
        gesture: "tile.open",
      });
    },
    [TEAM_KEY, SCRATCH] as const,
  );
  expect(await tileLeaves(page)).toEqual([SCRATCH]);
  await expect(tile(page, SCRATCH).getByTestId("workspace-terminal-empty")).toBeVisible();
  await expect(tile(page, SCRATCH).getByTestId("workspace-tile-close")).toHaveCount(0);
});
