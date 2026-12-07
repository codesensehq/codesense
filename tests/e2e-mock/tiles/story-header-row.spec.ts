// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { holdLayout, slotShowsInItsProject, writeLayout } from "./fixtures/app-layout";
import { leaf, split } from "./fixtures/tile-host";

slotShowsInItsProject(test);

/**
 * A story workspace's header row is held from the first render while the team has a story
 * workspace open (`?tiles=on`): the first click into the story's tile makes it the active
 * workspace and fills the header in, and no tile on screen moves.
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

test("the first click into a story's tile fills its header in and moves no tile @p0", async ({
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
  // The active folder workspace heads the row with its name; no story's header yet.
  await expect(page.getByTestId("workspace-header-name")).toHaveCount(0);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const before = await tileRects(page);

  // The story's tile has no terminal yet, so its first control is the tab bar's + (at the body's
  // top left), which opens the New tab menu; its Terminal row starts a shell in the story.
  await page.locator(`[data-tile-body="${STORY_WS}"]`).click({ position: { x: 20, y: 20 } });
  await page.locator('[data-new-tab-row="Terminal"]').click();
  await expect(page.getByTestId("workspace-header-name")).toHaveText("431");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const after = await tileRects(page);
  for (const key of TILES)
    for (const side of ["x", "y", "width", "height"] as const)
      expect(
        Math.abs(after[key][side] - before[key][side]),
        `${key} keeps its ${side}`,
      ).toBeLessThanOrEqual(1);
});
