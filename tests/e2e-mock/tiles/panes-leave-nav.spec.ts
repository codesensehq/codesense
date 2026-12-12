// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, longMarkdown, openFileTiles, pressMod } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Collapsing and reopening another pane never touches the nav: with tiles short of room, the
 * right bar or the bottom going and coming back leaves the nav's collapsed state exactly as the
 * person left it. A watcher counts every write of it from before the first toggle, so a flash that
 * ends where it started still fails.
 */

const FILES = {
  "guide.md": longMarkdown("Guide", "lanterns", 10),
  "other.md": longMarkdown("Other", "kettles", 10),
  "paper.md": longMarkdown("Paper", "ribbons", 10),
};
const TREE = split(
  "row",
  ["guide.md", "other.md", "paper.md"].map((path) => leaf(docKey(path))),
);

type Watched = Window & { __navWrites?: string[] };

const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });
const navOpen = async (page: Page) => ((await nav(page).boundingBox())?.width ?? 0) > 100;

/** Starts counting writes of the nav's collapsed state: its `inert`, and its border's collapsed
 *  role and `aria-expanded`. */
async function watchNav(page: Page) {
  await expect.poll(() => navOpen(page), { timeout: 30_000 }).toBe(true);
  const navEl = await nav(page).elementHandle();
  const border = await page
    .getByTestId("nav-collapse-divider")
    .locator("visible=true")
    .elementHandle();
  await page.evaluate(
    ([navEl, border]) => {
      const w = window as Watched;
      w.__navWrites = [];
      const record = (list: MutationRecord[]) =>
        list.forEach((m) =>
          w.__navWrites!.push(`${m.attributeName}@${Math.round(performance.now())}`),
        );
      new MutationObserver(record).observe(navEl!, {
        attributes: true,
        attributeFilter: ["inert"],
      });
      new MutationObserver(record).observe(border!, {
        attributes: true,
        attributeFilter: ["role", "aria-expanded"],
      });
    },
    [navEl, border] as const,
  );
}

const navWrites = (page: Page) => page.evaluate(() => (window as Watched).__navWrites ?? []);

/** About 2 s for any fold to land, then: not one write of the nav's state, and it is open. */
async function expectNavUntouched(page: Page) {
  await page.waitForTimeout(2_000);
  expect(await navWrites(page)).toEqual([]);
  expect(await navOpen(page)).toBe(true);
}

const rails = (page: Page) => page.locator("[data-tile-rail]").locator("visible=true");

/** Three file tiles in a 1100 px window: about the room three floors need beside the nav, where a
 *  solver that folded the nav flipped it on every pass. */
async function threeTiles(page: Page) {
  await openFileTiles(page, TREE, FILES);
  await page.setViewportSize({ width: 1100, height: 950 });
}

test("collapsing and reopening the right bar never writes the nav's collapsed state @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  // The right bar steps aside wherever the bottom is a slot: this spec's main-workspace project has
  // no bar. The right slot's own toggling is the bottom's test below and right-slot.spec.ts.
  test.skip(
    test.info().project.name === "tiles-main-workspace-chromium",
    "the right bar steps aside for the right slot",
  );
  await threeTiles(page);
  const bar = page.getByTestId("right-bar");
  await pressMod(page, "j");
  await expect(bar).toBeVisible();
  // Beside the docked bar the tiles are short of room: they fold to rails, not the nav.
  await expect(rails(page).first()).toBeVisible();
  await watchNav(page);

  // By its toggle, then by the key.
  await page.getByRole("button", { name: /^Right bar/ }).click();
  await expect(bar).toBeHidden();
  await pressMod(page, "j");
  await expect(bar).toBeVisible();
  await pressMod(page, "j");
  await expect(bar).toBeHidden();
  await expectNavUntouched(page);
});

test("collapsing and reopening the bottom never writes the nav's collapsed state @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await threeTiles(page);
  const section = page.getByTestId("terminal-section");
  const shown = async () => ((await section.boundingBox())?.height ?? 0) > 40;
  await expect.poll(shown).toBe(true);
  await watchNav(page);

  // By the key, then by its edge.
  await pressMod(page, "\\");
  await expect.poll(shown).toBe(false);
  await pressMod(page, "\\");
  await expect.poll(shown).toBe(true);
  await pressMod(page, "\\");
  await expect.poll(shown).toBe(false);
  await page.getByTestId("terminal-drag-handle").click();
  await expect.poll(shown).toBe(true);
  await expectNavUntouched(page);
});
