// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, longMarkdown, openFileTiles, shownFrame, shownTree } from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * A tile group moves through the layout's columns: up and down trade places in its column, left
 * and right join the next column, and at the window's edge it splits off into a column of its
 * own. Move group ▸ on its ⋯ menu and ⌃⌥⌘+arrow (macOS only) run the same move, each one undo
 * step. A whole group dropped on another's middle joins it as tabs; nothing swaps any more.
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

type Node = { kind: "leaf"; id: string } | { kind: "split"; axis: string; children: Node[] };
/** The tree as nested ids: a column or a row of its children, a leaf by its file. */
const shape = async (page: Page): Promise<unknown> => {
  const walk = (node: Node): unknown =>
    node.kind === "leaf"
      ? node.id.split("/").at(-1)
      : { [node.axis]: node.children.map((child) => walk(child)) };
  return walk(JSON.parse(await shownTree(page)) as Node);
};

/** Moves group `cell` one step `way` from its ⋯ menu's Move group ▸. */
async function moveByMenu(page: Page, cell: string, way: "Left" | "Right" | "Up" | "Down") {
  await shownFrame(page, cell)
    .getByTestId("tile-tab-bar")
    .getByRole("button", { name: /^More for/ })
    .click();
  await page.getByRole("menuitem", { name: "Move group" }).click();
  await page.getByRole("menuitem", { name: way, exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

const STEPS = [
  { way: "Up", tree: { row: [{ column: ["b.md", "a.md"] }, "c.md", "d.md"] } },
  { way: "Right", tree: { row: ["a.md", { column: ["b.md", "c.md"] }, "d.md"] } },
  { way: "Left", tree: { row: [{ column: ["b.md", "a.md"] }, "c.md", "d.md"] } },
  { way: "Down", tree: { row: [{ column: ["a.md", "b.md"] }, "c.md", "d.md"] } },
] as const;

test("up, right, left and down from Move group ▸ walk a group round its columns and back @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, START, FILES);
  await expect(shownFrame(page, B)).toBeVisible({ timeout: 30_000 });
  for (const step of STEPS) {
    await moveByMenu(page, B, step.way);
    await expect.poll(() => shape(page), { message: step.way }).toEqual(step.tree);
  }
});

test("left at the window's edge splits a group off into its own column; right rejoins @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, START, FILES);
  await expect(shownFrame(page, B)).toBeVisible({ timeout: 30_000 });
  await moveByMenu(page, B, "Left");
  await expect.poll(() => shape(page)).toEqual({ row: ["b.md", "a.md", "c.md", "d.md"] });
  await moveByMenu(page, B, "Right");
  await expect
    .poll(() => shape(page))
    .toEqual({ row: [{ column: ["a.md", "b.md"] }, "c.md", "d.md"] });
});

test("⌃⌥⌘+arrow moves the focused group, and ⌥⌘Z undoes each step @p1", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "webkit", "⌃⌥⌘ chords fire on macOS only");
  test.setTimeout(120_000);
  await openFileTiles(page, START, FILES);
  await expect(shownFrame(page, B)).toBeVisible({ timeout: 30_000 });
  await shownFrame(page, B).getByRole("tab").first().click();
  for (const step of STEPS.slice(0, 2)) {
    await page.keyboard.press(`Control+Meta+Alt+Arrow${step.way}`);
    await expect.poll(() => shape(page), { message: step.way }).toEqual(step.tree);
  }
  await page.keyboard.press("Meta+Alt+z");
  await expect.poll(() => shape(page)).toEqual(STEPS[0].tree);
});
