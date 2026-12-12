// SPDX-License-Identifier: MIT
import { activeTeamKey, holdLayout, skipForemanLanding } from "./fixtures/app-layout";
import { expect, test, type Page } from "./fixtures/terminal-renderer";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * With tiles on, ⌥⌘← and ⌥⌘→ from a clicked tab move focus to the column beside even when it is an
 * empty workspace column (only "New terminal" to show): focus lands on that column's New terminal
 * button and never leaves the tiles.
 */

const TEAM_KEY = "acme/widgets:default";
const SCRATCH = "generic:/mock/users/4242/orgs/acme/widgets/default/content/scratch";

const viewerLoaded = (page: Page) =>
  page.evaluate(() => {
    const s = window.__stores?.useViewerStore.getState();
    return Boolean(s?.stateLoaded && s.terminalLayout.hydrated);
  });

/** The tile frame or body holding keyboard focus, or "outside" when none does. */
const focusedTile = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return (
      el?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame ??
      el?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody ??
      "outside"
    );
  });

/** Draws SCRATCH (empty) beside a workspace that has tabs; returns that workspace's id. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect.poll(() => viewerLoaded(page), { timeout: 60_000 }).toBe(true);
  await holdLayout(page, TEAM_KEY);
  const other = await page.evaluate(
    ([teamKey, scratch]) => {
      const s = window.__stores!.useViewerStore.getState();
      return (s.workspaces[teamKey] as { id: string }[])
        .map((w) => w.id)
        .find((id) => id !== scratch)!;
    },
    [TEAM_KEY, SCRATCH] as const,
  );
  await page.evaluate(
    ([teamKey, other, tree]) => {
      const store = window.__stores!.useViewerStore.getState();
      store.switchWorkspace(teamKey, other);
      store.commitForegroundTileTree(teamKey, tree as never, { gesture: "tile.open" });
    },
    [TEAM_KEY, other, split("row", [leaf(SCRATCH), leaf(other)])] as const,
  );
  await expect(
    page
      .locator(`[data-tile-body="${SCRATCH}"][data-tile-shown="true"]`)
      .getByTestId("workspace-terminal-empty"),
  ).toBeVisible();
  return other;
}

test("⌥⌘← from a tile into an empty column lands on its New terminal button @p0", async ({
  page,
}) => {
  const other = await open(page);
  await page
    .locator(`[data-tile-body="${other}"][data-tile-shown="true"]`)
    .getByRole("tab")
    .first()
    .click();
  await page.keyboard.press("Meta+Alt+ArrowLeft");
  await expect.poll(() => focusedTile(page)).toBe(SCRATCH);
  await expect(page.getByTestId("workspace-terminal-empty-new")).toBeFocused();
  await page.keyboard.press("Meta+Alt+ArrowRight");
  await expect.poll(() => focusedTile(page)).toBe(other);
});
