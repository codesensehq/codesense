// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Opening a story lays out its arrangement in its workspace's region of the app's tiles
 * (`?tiles=on`): the story page, the story lead's tile and the workspace's content cell. The tiles
 * already on screen beside it, another team's agent among them, keep their nodes and rects, and a
 * second open lays out nothing.
 */

// The agents world's team.
const TEAM_KEY = "acme/widgets:default";
const STORY = "431";
const STORY_WS = `story:${STORY}`;
const NOTES = "notes:scratch";
// An agent of another team than the window's.
const OTHER_AGENT = "agent:acme:core/dev";
const BESIDE = [NOTES, OTHER_AGENT];
const STORY_PAGE = `story-page:${STORY}`;

/** The viewer has read its saved state and the terminal layout. */
const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** Opens story 431 through the app's open, its team and workspace record answered in the page
 *  (the mock team has no story files); nothing is launched. */
const openStory = (page: Page) =>
  page.evaluate(
    async ([teamKey, story, storyWs]) => {
      const ws = await import(/* @vite-ignore */ "/src/features/viewer/lib/story-workspace.ts");
      const day = "/src/features/viewer/lib/story-workspace.test-util.ts";
      const { sampleDayRows } = await import(/* @vite-ignore */ day);
      // The app's own store (an import by path can load a second copy of the module).
      const useViewerStore = window.__stores!.useViewerStore;
      const viewer = "/src/shared/stores/viewer-store.ts";
      const { selectForegroundTileRoot } = await import(/* @vite-ignore */ viewer);
      const [org, team] = teamKey.split(":");
      const open = await ws.openStoryWorkspace(story, {
        resolveTeam: async () => ({ org, team }),
        ensureOpen: async () => storyWs,
        tree: (tk: string) => selectForegroundTileRoot(useViewerStore.getState(), tk),
        saved: async () => null,
        sessions: () => sampleDayRows(),
        commit: (tk: string, next: unknown) =>
          useViewerStore
            .getState()
            .commitForegroundTileTree(tk, next as never, { gesture: "tile.open" }),
      });
      return open ? (open.laidOut ?? "nothing") : "not opened";
    },
    [TEAM_KEY, STORY, STORY_WS] as const,
  );

/** A tile's body node, marked so a remount shows, and its rect. */
const tileBody = (page: Page, key: string, mark?: boolean) =>
  page.evaluate(
    ([key, mark]) => {
      const el = document.querySelector<HTMLElement & { __kept?: boolean }>(
        `[data-tile-body="${key}"]`,
      );
      if (!el) return null;
      if (mark) el.__kept = true;
      const { x, y, width, height } = el.getBoundingClientRect();
      return { kept: el.__kept === true, rect: { x, y, width, height } };
    },
    [key, mark ?? false] as const,
  );

test("opening a story leaves the tiles beside its workspace where they were @p0", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  // The story's workspace is open (no shell), alone in the team's tiles beside a Notes tile and
  // another team's agent.
  await page.evaluate(
    ([teamKey, story, storyWs]) => {
      const store = window.__stores!.useViewerStore;
      store.getState().setTerminalVisible(true);
      for (const ws of store.getState().workspaces[teamKey] ?? [])
        store.getState().closeWorkspace(teamKey, ws.id);
      store.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [teamKey]: [
            ...(s.workspaces[teamKey] ?? []),
            { id: storyWs, kind: "story", storyId: story, name: story, cwd: "" } as never,
          ],
        },
      }));
    },
    [TEAM_KEY, STORY, STORY_WS] as const,
  );
  await holdLayout(page, TEAM_KEY);
  await writeLayout(
    page,
    TEAM_KEY,
    split("row", [leaf(STORY_WS), split("column", [leaf(NOTES), leaf(OTHER_AGENT)])]),
  );
  const before = new Map<string, Awaited<ReturnType<typeof tileBody>>>();
  for (const key of BESIDE) {
    await expect(page.locator(`[data-tile-body="${key}"]`)).toHaveCount(1);
    before.set(key, await tileBody(page, key, true));
    expect(before.get(key), key).not.toBeNull();
  }

  expect(await openStory(page)).toBe("built-in");
  await expect(page.locator(`[data-tile-body="${STORY_PAGE}"]`)).toHaveCount(1);
  for (const key of BESIDE) {
    const after = await tileBody(page, key);
    expect(after?.kept, `${key} keeps its node`).toBe(true);
    // Within a pixel once the split settles: the dividers round to half pixels as the story page
    // splits in beside it, and WebKit can take more than a frame to lay the split out.
    for (const side of ["x", "y", "width", "height"] as const)
      await expect
        .poll(
          async () =>
            Math.abs((await tileBody(page, key))!.rect[side] - before.get(key)!.rect[side]),
          { message: `${key} keeps its ${side}` },
        )
        .toBeLessThanOrEqual(1);
  }

  // A second open lays out nothing and makes no second story page.
  expect(await openStory(page)).toBe("nothing");
  await expect(page.locator(`[data-tile-body="${STORY_PAGE}"]`)).toHaveCount(1);
});
