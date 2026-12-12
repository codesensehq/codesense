// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";
import { skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A diff tile for a workspace that is no story's (a folder workspace) lists that folder's changed
 * files, and never says its worktree is gone. A tile too small for both panes shows the file list
 * first, then the diff after a file press, and "Files" goes back.
 */

const TEAM_KEY = "acme/widgets:default";
const KEY = "diff:source:notes";

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

test("a folder workspace's diff tile shows its changed files, not 'gone' @p0", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await page.evaluate(
    async ([team, key]) => {
      const { useViewerStore } = await import("/src/shared/stores/viewer-store.ts");
      useViewerStore.setState((s) => ({
        workspaces: {
          ...s.workspaces,
          [team]: [
            ...(s.workspaces[team] ?? []),
            { id: "w-notes", kind: "generic", cwd: "/mock/work/notes", status: "ready" },
          ],
        },
      }));
      const { openKeyInTiles } = await import("/src/features/viewer/lib/tile-key-actions.ts");
      openKeyInTiles(team, key);
    },
    [TEAM_KEY, KEY] as const,
  );
  const files = page.getByRole("list", { name: "Changed files" });
  await expect(files).toBeVisible();
  expect(await files.getByRole("button").count()).toBeGreaterThan(0);
  await expect(page.getByText(/worktree is gone/i)).toHaveCount(0);
});
