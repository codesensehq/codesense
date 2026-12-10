// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, longMarkdown, openFileTiles, shownFrame, shownTree } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A tile group spans one band at a time, like a table cell's colspan: B, under A in col 1, spans
 * into col 2 at its own height, C keeping the top of col 2, and the opposite way gives the band
 * back exactly. Span ▸ on its ⋯ menu and ⌃⌘+arrow (macOS only) run the same span. Where there is
 * nothing to span into, nothing changes and the status line says so.
 */

const A = docKey("a.md");
const B = docKey("b.md");
const C = docKey("c.md");
const D = docKey("d.md");
const FILES = {
  "a.md": longMarkdown("A", "lanterns", 2),
  "b.md": longMarkdown("B", "kettles", 2),
  "c.md": longMarkdown("C", "teapots", 2),
  "d.md": longMarkdown("D", "ladles", 2),
};
// Col 1 holds A over B; cols 2 and 3 hold C and D.
const START = split("row", [split("column", [leaf(A), leaf(B)]), leaf(C), leaf(D)]);
const BEFORE = { row: [{ column: ["a.md", "b.md"] }, "c.md", "d.md"] };
const SPANNED = { row: [{ column: [{ row: ["a.md", "c.md"] }, "b.md"] }, "d.md"] };

type Node = { kind: "leaf"; id: string } | { kind: "split"; axis: string; children: Node[] };
/** The tree as nested ids: a column or a row of its children, a leaf by its file. */
const shape = async (page: Page): Promise<unknown> => {
  const walk = (node: Node): unknown =>
    node.kind === "leaf"
      ? node.id.split("/").at(-1)
      : { [node.axis]: node.children.map((child) => walk(child)) };
  const tree = JSON.parse(await shownTree(page)) as Node | null;
  return tree ? walk(tree) : null;
};

/** Spans group `cell` one band `way` from its ⋯ menu's Span ▸. */
async function spanByMenu(page: Page, cell: string, way: "Left" | "Right" | "Up" | "Down") {
  await shownFrame(page, cell)
    .getByTestId("tile-tab-bar")
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitem", { name: "Span", exact: true }).click();
  await page.getByRole("menuitem", { name: way, exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

test("Span ▸ Right spans B into col 2 at its own height, and Left gives the band back @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, START, FILES);
  await expect(shownFrame(page, B)).toBeVisible({ timeout: 30_000 });
  await spanByMenu(page, B, "Right");
  await expect.poll(() => shape(page)).toEqual(SPANNED);
  // B's frame now runs under C, across both columns.
  const b = (await shownFrame(page, B).boundingBox())!;
  const c = (await shownFrame(page, C).boundingBox())!;
  expect(b.x + b.width).toBeGreaterThan(c.x + c.width - 4);
  await spanByMenu(page, B, "Left");
  await expect.poll(() => shape(page)).toEqual(BEFORE);
});

test("⌃⌘+arrow spans and gives back; with nothing to span into, the status line says so @p1", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "webkit", "⌃⌘ chords fire on macOS only");
  test.setTimeout(120_000);
  await openFileTiles(page, START, FILES);
  await expect(shownFrame(page, B)).toBeVisible({ timeout: 30_000 });
  await shownFrame(page, B).getByRole("tab").first().click();
  await page.keyboard.press("Control+Meta+ArrowRight");
  await expect.poll(() => shape(page)).toEqual(SPANNED);
  await page.keyboard.press("Control+Meta+ArrowLeft");
  await expect.poll(() => shape(page)).toEqual(BEFORE);
  // B reaches the window's left edge with no span to give back.
  await page.keyboard.press("Control+Meta+ArrowLeft");
  await expect(page.getByTestId("status-line")).toContainText("Nothing to span into here");
  await expect.poll(() => shape(page)).toEqual(BEFORE);
});

test("a span over a whole group covers it, its body kept; the chip names it and uncovers it @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, START, FILES);
  await expect(shownFrame(page, D)).toBeVisible({ timeout: 30_000 });
  // D's body, to check it is the same node when it comes back.
  await page
    .locator(`[data-tile-body="${D}"]`)
    .first()
    .evaluate((el) => el.setAttribute("data-probe", "kept"));
  // The chip names D's group, as its header does, never its tab.
  const dGroup = (await shownFrame(page, D).getByTestId("tile-group-header-name").textContent())!;
  await spanByMenu(page, C, "Right");
  await expect.poll(() => shape(page)).toEqual({ row: [{ column: ["a.md", "b.md"] }, "c.md"] });
  const chip = shownFrame(page, C).locator("[data-tile-cover-chip]");
  await expect(chip).toHaveText(`covering ${dGroup}`);
  // Covered, D's body stays mounted, hidden.
  await expect(page.locator(`[data-tile-body="${D}"][data-probe="kept"]`)).toHaveCount(1);
  await chip.click();
  await expect.poll(() => shape(page)).toEqual(BEFORE);
  await expect(page.locator(`[data-tile-body="${D}"][data-probe="kept"]`)).toHaveCount(1);
  await expect(shownFrame(page, C).locator("[data-tile-cover-chip]")).toHaveCount(0);
});
