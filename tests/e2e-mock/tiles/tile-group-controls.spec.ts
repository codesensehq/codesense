// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  docKey,
  longMarkdown,
  serveFiles,
  shownFrame,
  shownTree,
} from "./fixtures/file-tiles";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * Every tile group's header ends with the box Maximize tile group (Restore tile group while it
 * fills, the same box icon) and × Close tile group (SV-TW-331); minimize is gone. The box expands the group over its workspace's tiles, the
 * others hidden but mounted, and ⧉, Esc or the chip restores the layout; alone, □ is disabled.
 * The bar's × closes the whole group, not its active tab, and ⌘Z brings it back. ⇧⌘M expands the
 * focused group inside a workspace's own tile tree too.
 */

const A = docKey("a.md");
const B = docKey("b.md");
const C = docKey("c.md");
const FILES = {
  "a.md": longMarkdown("A", "lanterns", 3),
  "b.md": longMarkdown("B", "kettles", 3),
  "c.md": longMarkdown("C", "ribbons", 3),
};

async function openTiles(page: Page, tree: SavedNode) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on&persist=session");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, FILES);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, tree);
  await expect(shownFrame(page, A)).toBeVisible({ timeout: 30_000 });
}

/** The expanded group's box, pressed: no chip says what is hidden (SV-TW-331). */
const chip = (page: Page) => page.locator('[data-tile-group-expand][aria-pressed="true"]');
const maximize = (page: Page, cell: string) =>
  shownFrame(page, cell).getByRole("button", { name: "Maximize tile group" });
const restore = (page: Page, cell: string) =>
  shownFrame(page, cell).getByRole("button", { name: "Restore tile group" });
/** The frames of `cell`, shown or hidden: a hidden group stays mounted. */
const mounted = (page: Page, cell: string) => page.locator(`[data-tile-frame="${cell}"]`);

/** Runs a registered shortcut action (a synthetic key press reaches no shortcut listener here). */
const run = (page: Page, id: string) =>
  page.evaluate(async (id) => {
    const { findShortcutAction } = await import(
      /* @vite-ignore */ "/src/shared/lib/shortcuts/registry.ts"
    );
    await findShortcutAction(id)?.run();
  }, id);

/** The scopes with an expanded tile, as the expand store keeps them. */
const expandedScopes = (page: Page) =>
  page.evaluate(async () => {
    const { useTileExpand } = await import(/* @vite-ignore */ "/src/shared/stores/tile-expand.ts");
    return Object.keys(useTileExpand.getState().byTeam);
  });

const undo = (page: Page) =>
  page.evaluate(
    async ([keys, teamKey]) => {
      const { undoTileLayout } = await import(/* @vite-ignore */ keys);
      return undoTileLayout(teamKey) as boolean;
    },
    [STORES.keys, TEAM_KEY] as const,
  );

test("each group's bar ends □ and × in that order, with their titles, and no minimize @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B)]));
  for (const cell of [A, B]) {
    const frame = shownFrame(page, cell);
    await expect(frame.getByRole("button", { name: "Minimize tile group" })).toHaveCount(0);
    const buttons = [
      frame.getByRole("button", { name: "Maximize tile group" }),
      frame.getByRole("button", { name: "Close tile group" }),
    ];
    const xs: number[] = [];
    for (const button of buttons) {
      await expect(button).toBeVisible();
      xs.push((await button.boundingBox())!.x);
    }
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    await expect(buttons[0]).toHaveAttribute("title", "Maximize tile group");
    await expect(buttons[1]).toHaveAttribute("title", "Close tile group");
  }
});

test("□ fills the area with the others hidden but mounted; the box again, Esc and undo restore it @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B), leaf(C)]));
  const before = await shownTree(page);
  const widthBefore = (await shownFrame(page, B).boundingBox())!.width;

  await maximize(page, B).click();
  await expect(chip(page)).toBeVisible();
  await expect(restore(page, B)).toHaveAttribute("title", "Restore tile group");
  expect((await shownFrame(page, B).boundingBox())!.width).toBeGreaterThan(widthBefore * 2);
  for (const cell of [A, C]) {
    await expect(shownFrame(page, cell)).toBeHidden();
    await expect(mounted(page, cell)).toHaveCount(1);
  }

  // ⧉ puts the layout and its sizes back.
  await restore(page, B).click();
  await expect(chip(page)).toHaveCount(0);
  await expect(shownFrame(page, A)).toBeVisible();
  await expect(shownFrame(page, C)).toBeVisible();
  expect(Math.abs((await shownFrame(page, B).boundingBox())!.width - widthBefore)).toBeLessThan(2);
  expect(await shownTree(page)).toBe(before);

  // Esc from the group's bar restores too.
  await maximize(page, A).click();
  await expect(chip(page)).toBeVisible();
  await shownFrame(page, A).getByRole("tab").first().focus();
  await page.keyboard.press("Escape");
  await expect(chip(page)).toHaveCount(0);
  await expect(shownFrame(page, B)).toBeVisible();

  // One layout-undo step: undo of the maximize restores, and the layout is unchanged.
  await maximize(page, C).click();
  await expect(chip(page)).toBeVisible();
  expect(await undo(page)).toBe(true);
  await expect(chip(page)).toHaveCount(0);
  expect(await shownTree(page)).toBe(before);
});

test("alone in its scope, □ is disabled: nothing else to hide @p0", async ({ page }) => {
  test.setTimeout(120_000);
  await openTiles(page, leaf(A));
  const button = shownFrame(page, A).getByRole("button", { name: "Maximize tile group" });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute("title", "Nothing else to hide");
});

test("× closes the whole group, not its active tab, and ⌘Z brings it back @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openTiles(page, split("row", [leaf(A), leaf(B), leaf(C)]));
  const before = await shownTree(page);

  await shownFrame(page, B).getByRole("button", { name: "Close tile group" }).click();
  await expect(shownFrame(page, B)).toHaveCount(0);
  await expect(shownFrame(page, A)).toBeVisible();
  await expect(shownFrame(page, C)).toBeVisible();
  // The neighbours take the space.
  expect((await shownFrame(page, A).boundingBox())!.width).toBeGreaterThan(600);

  expect(await undo(page)).toBe(true);
  await expect(shownFrame(page, B)).toBeVisible();
  expect(await shownTree(page)).toBe(before);
});

test("⇧⌘M expands the focused group inside a workspace's own tile tree, and again restores @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => localStorage.setItem("mock.tilesRightSlot", "on"));
  const AGENTS_TEAM = "acme/widgets:default";
  const column = page.getByTestId("right-slot-column");
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(AGENTS_TEAM);
  await page.getByRole("button", { name: /^Expand right area/ }).click();
  await column.getByRole("button", { name: /^Right pane: / }).click();
  await page
    .getByRole("listbox")
    .locator("[role=option]:not([aria-disabled=true])")
    .first()
    .click();
  // A second group beside the workspace's tile, in the workspace's own tree.
  const INBOX = "inbox:acme/widgets";
  await page.evaluate(async (inbox) => {
    const { useSlotAreas } = await import(
      /* @vite-ignore */ "/src/features/shell/slots/slot-areas.ts"
    );
    const key = useSlotAreas.getState().bindings.right as string;
    const store = window.__stores!.useViewerStore.getState();
    const root = store.workspaceTileLayout[key]!;
    const pair = {
      kind: "split",
      axis: "row",
      children: [root, { kind: "leaf", id: inbox }],
      sizes: [50, 50],
    };
    store.commitWorkspaceTileTree(key, pair as never, { gesture: "tile.open" });
  }, INBOX);
  const inbox = column.locator(`[data-tile-frame="${INBOX}"]`);
  await expect(inbox).toBeVisible();
  await inbox.getByRole("tab").first().focus();
  await expect(chip(page)).toHaveCount(0);

  await run(page, "viewer.toggle-terminal-zoom");
  await expect(chip(page)).toBeVisible();
  // It expanded in the workspace's own tree, not the team's.
  expect(await expandedScopes(page)).toEqual([expect.stringContaining("|")]);
  await run(page, "viewer.toggle-terminal-zoom");
  await expect(chip(page)).toHaveCount(0);
  expect(await expandedScopes(page)).toEqual([]);
});
