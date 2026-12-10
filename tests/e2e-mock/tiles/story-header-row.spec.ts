// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { holdLayout, slotShowsInItsProject, writeLayout } from "./fixtures/app-layout";
import { leaf, split } from "./fixtures/tile-host";

slotShowsInItsProject(test);

/**
 * A story workspace's header is drawn in the workspace tile's own frame (`?tiles=on`): it spans
 * only that tile, a tile opened beside the workspace starts at the top of the row, and the header
 * is there from the first render, so no tile moves when the workspace becomes the active one.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";
const STORY_WS = "story:431";
const TILES = [STORY_WS, "notes:scratch", "agent:acme:core/dev"];

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** Every tile body's rect, by its key. */
const tileRects = (page: Page) =>
  page.evaluate((keys) => {
    const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
    for (const key of keys) {
      const el = document.querySelector(`[data-tile-body="${key}"]`);
      if (!el) continue;
      const { x, y, width, height } = el.getBoundingClientRect();
      rects[key] = { x, y, width, height };
    }
    return rects;
  }, TILES);

/** The first match's rect. */
const rectOf = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    });

test("a story's header spans only its tile and a neighbour starts at the top @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  // The story's workspace is open beside the team's other tiles, and not yet the active one.
  await page.evaluate(
    ([teamKey, storyWs]) => {
      const store = window.__stores!.useViewerStore;
      store.getState().setTerminalVisible(true);
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            { id: storyWs, kind: "story", storyId: "431", name: "431", cwd: "" } as never,
          ],
        },
      }));
    },
    [TEAM_KEY, STORY_WS] as const,
  );
  await holdLayout(page, TEAM_KEY);
  await writeLayout(
    page,
    TEAM_KEY,
    split("row", [leaf(STORY_WS), split("column", [leaf(TILES[1]), leaf(TILES[2])])]),
  );
  for (const key of TILES) await expect(page.locator(`[data-tile-body="${key}"]`)).toHaveCount(1);
  // Every workspace tile draws a header; the story's is the one in its own tile.
  await expect(
    page.locator(`[data-tile-frame="${STORY_WS}"]`).getByTestId("workspace-header-name"),
  ).toHaveText("431");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const header = await rectOf(
    page,
    `[data-tile-frame="${STORY_WS}"] [data-testid="workspace-header"]`,
  );
  const story = await rectOf(page, `[data-tile-body="${STORY_WS}"] [data-tile-frame]`);
  const notes = await rectOf(page, `[data-tile-body="${TILES[1]}"] [data-tile-frame]`);
  // The header is the workspace tile's width, at the tile's top.
  expect(Math.abs(header.x - story.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(header.width - story.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(header.y - story.y)).toBeLessThanOrEqual(1);
  expect(header.width).toBeLessThan(notes.x + notes.width - story.x);
  // The neighbour's top edge is level with the header's.
  expect(Math.abs(notes.y - header.y)).toBeLessThanOrEqual(1);
});

test("the first click into a story's tile moves no tile @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(
    ([teamKey, storyWs]) => {
      const store = window.__stores!.useViewerStore;
      store.getState().setTerminalVisible(true);
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            { id: storyWs, kind: "story", storyId: "431", name: "431", cwd: "" } as never,
          ],
        },
      }));
    },
    [TEAM_KEY, STORY_WS] as const,
  );
  await holdLayout(page, TEAM_KEY);
  await writeLayout(
    page,
    TEAM_KEY,
    split("row", [leaf(STORY_WS), split("column", [leaf(TILES[1]), leaf(TILES[2])])]),
  );
  for (const key of TILES) await expect(page.locator(`[data-tile-body="${key}"]`)).toHaveCount(1);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const before = await tileRects(page);
  // The story's tile has no terminal yet, so its first control is the tab bar's + (at the body's
  // top left), which opens the New tab menu; its Terminal row starts a shell in the story.
  await page.locator(`[data-tile-body="${STORY_WS}"]`).click({ position: { x: 20, y: 48 } });
  await page.locator('[data-new-tab-row="Terminal"]').click();
  // Every workspace tile draws a header; the story's is the one in its own tile.
  await expect(
    page.locator(`[data-tile-frame="${STORY_WS}"]`).getByTestId("workspace-header-name"),
  ).toHaveText("431");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const after = await tileRects(page);
  for (const key of TILES)
    for (const side of ["x", "y", "width", "height"] as const)
      expect(
        Math.abs(after[key][side] - before[key][side]),
        `${key} keeps its ${side}`,
      ).toBeLessThanOrEqual(1);
});

test("two story tiles each draw their own header, and F6 reaches the active one's @p0", async ({
  page,
}) => {
  const SECOND = "story:432";
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(
    ([teamKey, first, second]) => {
      const store = window.__stores!.useViewerStore;
      store.getState().setTerminalVisible(true);
      const story = (id: string) =>
        ({ id, kind: "story", storyId: id.slice(6), name: id.slice(6), cwd: "" }) as never;
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [...(s.workspaces[teamKey] ?? []), story(first), story(second)],
        },
      }));
    },
    [TEAM_KEY, STORY_WS, SECOND] as const,
  );
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, split("row", [leaf(STORY_WS), leaf(SECOND)]));
  // The second story is the active workspace.
  await page.evaluate(
    ([teamKey, second]) =>
      window.__stores!.useViewerStore.setState((s) => ({
        activeWorkspace: { ...s.activeWorkspace, [teamKey]: second },
      })),
    [TEAM_KEY, SECOND] as const,
  );
  // A story's header is the "Workspace header" toolbar; the Foreman's below is a plain group header.
  const headers = page.getByRole("toolbar", { name: "Workspace header" });
  await expect(headers).toHaveCount(2);
  for (const key of [STORY_WS, SECOND]) {
    const header = await rectOf(
      page,
      `[data-tile-frame="${key}"] [data-testid="workspace-header"]`,
    );
    const tile = await rectOf(page, `[data-tile-frame="${key}"]`);
    expect(Math.abs(header.x - tile.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(header.width - tile.width)).toBeLessThanOrEqual(1);
  }
  // F6 enters the header of the workspace tile holding focus (else the active one's), the one
  // stop: focus moves into the second story's tile, as a click there would.
  await page.locator(`[data-tile-frame="${SECOND}"] button`).first().focus();
  const entered = await page.evaluate(async () => {
    const landmarks = "/src/shared/tiling/landmarks.ts";
    const { focusLandmarkStop } = await import(/* @vite-ignore */ landmarks);
    const ok = focusLandmarkStop("workspace-header") as boolean;

    return ok
      ? document.activeElement?.closest("[data-tile-frame]")?.getAttribute("data-tile-frame")
      : null;
  });
  expect(entered).toBe(SECOND);
});
