// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * The diff tile is a diff app of its own, for any folder. Opened from an agent tile's ⋯ it lists
 * the changed files grouped by folder with the first file's diff beside them; in a narrow tile it
 * lists only, a tapped file shows its diff full-width and ‹ Files goes back. (The folder here is
 * the agent's worktree folder, which no roster row names: no story is needed to open it.)
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const AGENT = `agent:${ORG}:default/scout`;
const DIFF = "diff:source:BUG-142";
const TILES = "/src/features/viewer/lib/tile-terminals.ts";
const SESSIONS = "/src/features/inbox/hooks/use-inbox-sessions.ts";

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

const openAgent = (page: Page) =>
  page.evaluate(
    async ([tiles, sessions, teamKey, org, beside]) => {
      const { openTerminalInTile } = await import(/* @vite-ignore */ tiles);
      const { useInboxSessionsStore } = await import(/* @vite-ignore */ sessions);
      const ref = { kind: "agent", org, team: "default", name: "scout" };
      const rows = useInboxSessionsStore.getState().sessions;
      return openTerminalInTile(teamKey, ref, { beside, axis: "row", side: "after" }, rows) as {
        status: string;
      };
    },
    [TILES, SESSIONS, TEAM_KEY, ORG, CONTENT_WS] as const,
  );

async function openDiffFromAgent(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.goto("/?agents=team&tiles=on&worker=1");
  await expect.poll(() => activeTeamKey(page), { timeout: 20_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page)).toBe(true);
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  expect((await openAgent(page)).status).toBe("opened");
  await expect(page.locator(`[data-tile-body="${AGENT}"]`)).toHaveCount(1);
  await page
    .getByTestId("tile-tab-bar")
    .filter({ has: page.locator(`[data-tile-tab="${AGENT}"]`) })
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitem", { name: "Diff", exact: true }).click();
  await expect(page.locator(`[data-tile-body="${DIFF}"]`)).toHaveCount(1);
}

const diffTile = (page: Page) => page.locator(`[data-tile-body="${DIFF}"]`);

test("an agent tile's ⋯ opens the diff of its folder: history, files by folder and the first diff @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openDiffFromAgent(page, { width: 2200, height: 950 });
  const tile = diffTile(page);
  await expect(tile.getByText("Loading the changes…")).toHaveCount(0);
  await expect(tile.getByText("BUG-142", { exact: true }).first()).toBeVisible();
  await expect(tile.getByRole("button", { name: "Working changes" })).toBeVisible();
  const list = tile.getByRole("list", { name: "Changed files" });
  await expect(list).toBeVisible();
  await expect(list.getByRole("button").first()).toBeVisible();
  // A file's diff is drawn beside the list, no tap needed.
  await expect(tile.getByRole("button", { name: "Next file" })).toBeVisible();
});

test("a narrow diff tile takes steps: history, files, then a file's diff, each with a way back @p0", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openDiffFromAgent(page, { width: 1000, height: 950 });
  const tile = diffTile(page);
  const box = await tile.boundingBox();
  expect(box?.width ?? 0).toBeLessThan(560);
  const list = tile.getByRole("list", { name: "Changed files" });
  await expect(list).toHaveCount(0);
  await tile.getByRole("button", { name: "Working changes" }).click();
  await expect(list).toBeVisible();
  await list.getByRole("button").first().click();
  await expect(tile.getByRole("button", { name: "Next file" })).toBeVisible();
  await expect(list).toHaveCount(0);
  await tile.getByRole("button", { name: "Files" }).click();
  await expect(list).toBeVisible();
  await tile.getByRole("button", { name: "History" }).click();
  await expect(tile.getByRole("button", { name: "Working changes" })).toBeVisible();
});
