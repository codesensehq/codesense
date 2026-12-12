// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "@playwright/test";

import { navOnContext, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await navOnContext(page);
});
// Sharp enough to read in the PR's screenshot.
test.use({ deviceScaleFactor: 2 });

/**
 * The Context nav's header at the nav's narrowest width (150px) and a few wider ones, on the
 * Private source with unsaved team edits: the status row is one line whose long words end in an
 * ellipsis with the full text in a tooltip, the filter field keeps its search icon, chip, input
 * and filter button on one row, and no progress bar or count trails a field that shows a chip.
 *
 * `SHOTS=<dir>` also saves the header at each width for the PR.
 */
const SHOTS = process.env.SHOTS;
const NARROWEST = 150;

/** The team nav: another surface draws the same list, so every lookup stays inside it. */
const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });

/** The mock has no private repo: this answers with an empty one. */
async function stubPrivateRepo(page: Page) {
  await page.addInitScript(() => {
    type Internals = {
      invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
    };
    let installed: Internals;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => installed,
      set: (internals: Internals) => {
        installed = internals;
        const original = internals.invoke.bind(internals);
        internals.invoke = (command, args = {}) => {
          if (command === "resolve_private_nav_source")
            return Promise.resolve({
              repoRoot: "/mock/private",
              contentPath: "/mock/private/content",
              prefix: "",
              baselineStarted: false,
              baselineError: null,
            });
          return original(command, args);
        };
      },
    });
  });
}

async function openTeam(page: Page) {
  await stubPrivateRepo(page);
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto("/?tiles=on&context=demo&edits=demo");
  await page.waitForFunction(() =>
    window.__stores?.useOrgStore.getState().orgs.some((o) => o.slug === "acme/widgets"),
  );
  await expect(page.getByRole("navigation", { name: "Team" })).toBeVisible({ timeout: 30_000 });
  // The dev server may reload the page once while it warms up: switch again if it did.
  await expect(async () => {
    await page.evaluate(() => {
      const { useOrgStore: org, useViewerStore: viewer } = window.__stores!;
      org.getState().setActiveOrg("acme/widgets");
      org.getState().setActiveTeam("default");
      viewer.setState({ workspaceTraySeenCoachmark: true });
    });
  }).toPass({ timeout: 30_000 });
  await expect(nav(page).getByTestId("left-nav-filter-field")).toBeVisible({ timeout: 30_000 });
}

const setNavWidth = (page: Page, w: number) =>
  page.evaluate(
    (w) => window.__stores!.useViewerStore.getState().updateSettings({ sidebarWidth: w }),
    w,
  );

/** The Private source, from the filter menu (the menu is portalled out of the nav). */
async function choosePrivate(page: Page) {
  await nav(page).getByTestId("left-nav-lens-button").click();
  await page.getByRole("menuitemradio", { name: /Private/ }).click();
  await expect(nav(page).getByTestId("left-nav-source-chip")).toBeVisible();
  await expect(nav(page).getByTestId("unsaved-team-edits")).toBeVisible();
  await page.keyboard.press("Escape");
}

type Box = { x: number; y: number; width: number; height: number };
const boxOf = async (l: Locator): Promise<Box> => {
  const b = await l.boundingBox();
  expect(b).not.toBeNull();
  return b!;
};
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width - 0.5 &&
  b.x < a.x + a.width - 0.5 &&
  a.y < b.y + b.height - 0.5 &&
  b.y < a.y + a.height - 0.5;
/** Each child's box sits inside the row's height and none overlaps another. */
async function oneLine(row: Locator, parts: Locator[]) {
  const r = await boxOf(row);
  const boxes = await Promise.all(parts.map(boxOf));
  for (const b of boxes) {
    expect(b.y).toBeGreaterThanOrEqual(r.y - 0.5);
    expect(b.y + b.height).toBeLessThanOrEqual(r.y + r.height + 0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(r.x + r.width + 0.5);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) expect(overlaps(boxes[i], boxes[j])).toBe(false);
  return { row: r, boxes };
}
/** A text element is one line: its height is no more than one line box. */
async function singleLine(l: Locator) {
  const { height, lineHeight } = await l.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      height: el.getBoundingClientRect().height,
      lineHeight: parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.5,
    };
  });
  expect(height).toBeLessThanOrEqual(lineHeight + 1);
}

/** Every label the row truncates ends in an ellipsis, and its control's tooltip has the words. */
async function ellipsized(row: Locator) {
  const texts = row.locator(".truncate");
  for (let i = 0; i < (await texts.count()); i++) {
    const text = texts.nth(i);
    if (!(await text.isVisible())) continue;
    await singleLine(text);
    expect(await text.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
    const tip = await text.evaluate((el) => el.closest("[title]")?.getAttribute("title") ?? "");
    expect(tip.length).toBeGreaterThan(0);
  }
}

async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  const top = await boxOf(nav(page).getByTestId("left-nav-scope-row"));
  const bottom = await boxOf(nav(page).getByTestId("left-nav-filter-field"));
  await page.screenshot({
    path: `${SHOTS}/${name}.png`,
    clip: {
      x: top.x - 4,
      y: top.y - 4,
      width: top.width + 8,
      height: bottom.y + bottom.height - top.y + 12,
    },
  });
}

test("the Context nav header stays one line per row at the narrowest width @p1", async ({
  page,
}) => {
  await openTeam(page);
  const header = nav(page).getByTestId("left-nav-scope-row");
  const field = nav(page).getByTestId("left-nav-filter-field");

  // AC 3: with no chip, the scope's story progress (when there is any) trails the field on its row.
  await setNavWidth(page, 240);
  const progress = nav(page).getByTestId("nav-story-progress");
  if (await progress.isVisible()) {
    const p = await boxOf(progress);
    const f = await boxOf(field);
    expect(p.y).toBeGreaterThanOrEqual(f.y - 0.5);
    expect(p.y + p.height).toBeLessThanOrEqual(f.y + f.height + 0.5);
  }

  await choosePrivate(page);
  for (const width of [NARROWEST, 240, 320, 420]) {
    await setNavWidth(page, width);
    await expect.poll(async () => (await boxOf(header)).width).toBeLessThanOrEqual(width);
    await shoot(page, `context-nav-header-${width}`);

    // AC 1: the status row is one line with nothing overlapping; long words end in an ellipsis,
    // and each control's tooltip has its full text.
    const label = header.getByTestId("left-nav-private-label");
    const unsaved = header.getByTestId("unsaved-team-edits");
    const status = header.getByTestId("git-status-button");
    const newButton = header.getByTestId("nav-new-button");
    const { row } = await oneLine(header, [label, unsaved, newButton, status]);
    expect(row.height).toBeLessThan(36);
    await ellipsized(header);
    await expect(label).toHaveAttribute("title", /Only you see them/);
    await expect(status).toHaveAttribute("title", /^Private · local only/);
    await expect(unsaved).toHaveAttribute("title", /\d/);

    // AC 2: the search icon, the chip, the input and the filter button share one row.
    const chip = field.getByTestId("left-nav-source-chip");
    const input = field.getByTestId("left-nav-search-input");
    const filter = field.getByTestId("left-nav-lens-button");
    const icon = field.locator("svg").first();
    expect((await boxOf(field)).height).toBeLessThan(32);
    await oneLine(field, [icon, chip, filter]);
    await ellipsized(field);
    await expect(chip).toHaveAttribute("title", "Private");
    const inputBox = await boxOf(input);
    const filterBox = await boxOf(filter);
    const mid = (b: Box) => b.y + b.height / 2;
    expect(Math.abs(mid(inputBox) - mid(filterBox))).toBeLessThan(4);
    expect(inputBox.x).toBeGreaterThan((await boxOf(chip)).x);
    expect(inputBox.x + inputBox.width).toBeLessThanOrEqual(filterBox.x + 0.5);

    // AC 3: a field showing a chip has no progress bar or count after it.
    await expect(nav(page).getByTestId("nav-story-progress")).toHaveCount(0);
    await expect(nav(page).getByTestId("nav-story-progress-bar")).toHaveCount(0);
  }
});
