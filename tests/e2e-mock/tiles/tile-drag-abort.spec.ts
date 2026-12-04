// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import {
  activeTeamKey,
  holdLayout,
  layoutRev,
  skipForemanLanding,
  writeLayout,
} from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A tile drag in the app, with tiles on (`?tiles=on`), cancelled mid-drag: by Esc, the window
 * losing focus, a lost pointer, or the source or target tile closed by another writer. Nothing
 * moves, the window commits nothing, no Undo line is posted, and the page is the pointer's again.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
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
const leavesOf = (tree: string) =>
  [CONTENT_WS, NOTES, INBOX].filter((key) => tree.includes(`"${key}"`));

const centreOf = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const dragging = (page: Page) =>
  page.evaluate(() => document.documentElement.classList.contains("dragging"));

/** The app on the team's three tiles, the window holding its layout. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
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
  await page.getByRole("button", { name: "Full screen" }).click();
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, TREE);
  await expect
    .poll(async () => leavesOf(await shownTree(page)))
    .toEqual([CONTENT_WS, NOTES, INBOX]);
  // The pointer's id, for a lost pointer to name.
  await page.evaluate(() =>
    window.addEventListener(
      "pointerdown",
      (e) => Object.assign(window, { lastPointerId: e.pointerId }),
      true,
    ),
  );
}

/** Presses the notes tile's tab and drags it over the inbox tile's centre, its swap zone lit. */
async function dragNotesOverInbox(page: Page) {
  const tab = `[data-tile-body="${NOTES}"] [data-tile-tab="${NOTES}"] [role="tab"]`;
  const from = await centreOf(page, tab);
  const to = await centreOf(page, `[data-tile-body="${INBOX}"]`);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await expect(page.locator('[data-tile-drag-layer] [data-drop-zone="center"]')).toHaveAttribute(
    "data-live",
    "true",
  );
  expect(await dragging(page)).toBe(true);
  return to;
}

const CANCELS: ReadonlyArray<[string, (page: Page) => Promise<unknown>, SavedNode]> = [
  ["Esc", (page) => page.keyboard.press("Escape"), TREE],
  [
    "the window losing focus",
    (page) => page.evaluate(() => window.dispatchEvent(new Event("blur"))),
    TREE,
  ],
  [
    "a lost pointer",
    (page) =>
      page.evaluate(() =>
        window.dispatchEvent(
          new PointerEvent("pointercancel", {
            pointerId: (window as unknown as { lastPointerId: number }).lastPointerId,
          }),
        ),
      ),
    TREE,
  ],
  [
    "the target tile closed",
    (page) => writeLayout(page, TEAM_KEY, split("row", [leaf(CONTENT_WS), leaf(NOTES)])),
    split("row", [leaf(CONTENT_WS), leaf(NOTES)]),
  ],
  [
    "the source tile closed",
    (page) => writeLayout(page, TEAM_KEY, split("row", [leaf(CONTENT_WS), leaf(INBOX)])),
    split("row", [leaf(CONTENT_WS), leaf(INBOX)]),
  ],
];

for (const [name, cancel, after] of CANCELS) {
  test(`a drag cancelled by ${name} moves nothing and writes nothing @p1`, async ({ page }) => {
    await open(page);
    const to = await dragNotesOverInbox(page);
    await cancel(page);
    await expect(page.locator("[data-tile-drag-layer]")).toHaveCount(0);
    expect(await dragging(page)).toBe(false);
    const expected = leavesOf(JSON.stringify(after));
    await expect.poll(async () => leavesOf(await shownTree(page))).toEqual(expected);
    const tree = await shownTree(page);
    const rev = await layoutRev(page, TEAM_KEY);

    // Releasing over the zone the drag had lit drops nothing.
    await page.mouse.up();
    await page.mouse.move(to.x + 10, to.y);
    await page.evaluate(async () => {
      const client = "/src/shared/stores/layout-store-client.ts";
      await (await import(/* @vite-ignore */ client)).flushGroupCommits();
    });
    expect(await shownTree(page)).toBe(tree);
    expect(await layoutRev(page, TEAM_KEY)).toBe(rev);
    await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0);
  });
}
