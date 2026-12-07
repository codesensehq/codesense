// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding, writeLayout } from "./fixtures/app-layout";
import {
  STORES,
  TEAM_KEY,
  docKey,
  focusedCell,
  longMarkdown,
  openFileTiles,
  shownFrame,
  shownTree,
  tabsOfCell,
} from "./fixtures/file-tiles";
import { leaf, split } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * An edit typed into a Markdown file tile survives what the tiles do around it and to it: another
 * tile focused, a split, a sibling moved, a sibling closed, the dirty tab itself split off into a
 * tile of its own and moved into another tile, and a keep-alive pushed past its hidden cap. After each, the editor still holds the typed text, the tab shows the unsaved dot in place
 * of ✕, and both the dot and ⌘W try to save first: the save is refused here, so the tab stays,
 * the failure reads in words, and no discard dialog ever appears. Each Markdown tile keeps its own scroll.
 *
 * The keep-alive step shows the draft beside 15 other bodies, then hides all 16 at once: past the
 * cap of 10 hidden bodies the fillers shown least recently go, and the dirty draft stays mounted.
 */

const DRAFT = docKey("draft.md");
const SIDE = docKey("side.md");
const OTHER = docKey("other.md");
const INBOX = "inbox:codesense/docs";

/** The name the tile `cell` shows in Move to ▸: its group's name. */
const groupName = (page: Page, cell: string) =>
  page.evaluate(
    async ([keys, teamKey, cell]) => {
      const { groupNameOfTile } = await import(/* @vite-ignore */ keys);
      return groupNameOfTile(teamKey, cell) as string;
    },
    ["/src/features/viewer/lib/tile-key-actions.ts", TEAM_KEY, cell] as const,
  );
const NOTES = "notes:scratch";
const FILLERS = Array.from({ length: 15 }, (_, i) => `filler-${String(i + 1).padStart(2, "0")}.md`);
const TYPED = "Freshly typed words";
const FILES: Record<string, string> = {
  "draft.md": "# Draft\n\nThe first paragraph.\n",
  "side.md": longMarkdown("Side", "kettles", 10),
  "other.md": "# Other\n\nAnother file.\n",
  ...Object.fromEntries(FILLERS.map((name) => [name, `# ${name}\n\nFiller text.\n`])),
};

const editor = (page: Page) => page.locator(`[data-tile-body="${DRAFT}"] .cm-content`);
const noDiscardDialog = (page: Page) =>
  page.getByRole("alertdialog").or(page.getByRole("dialog")).filter({
    hasText: "Discard unsaved edits?",
  });

/** Turns the tile's source mode on from its ⋯ menu (the stopgap until the mode switch lands). */
async function editSource(page: Page, cell: string, name: string) {
  await shownFrame(page, cell)
    .getByRole("button", { name: `More for ${name}` })
    .click();
  await page.getByRole("menuitem", { name: "Edit source" }).click();
}

/** Opens `key` as a tab of the focused tile, as the app's opens do. */
const openKey = (page: Page, key: string) =>
  page.evaluate(
    async ([keys, teamKey, key]) => {
      const { openKeyInTiles } = await import(/* @vite-ignore */ keys);
      return openKeyInTiles(teamKey, key) as boolean;
    },
    [STORES.keys, TEAM_KEY, key] as const,
  );

const leavesOf = (tree: string, keys: string[]) => keys.filter((k) => tree.includes(`"${k}"`));

/** Clicks the tab `name` in `cell`'s shown frame, which focuses that tile. */
async function focusTab(page: Page, cell: string, name: string | RegExp) {
  await shownFrame(page, cell).getByRole("tab", { name }).click();
  await expect.poll(() => focusedCell(page)).toBe(cell);
}

/** A close that tries to save and fails: the file stays open in `cell` with its edit, the failure
 *  reads in words on its bar, and no discard dialog asks. */
async function expectCloseRefused(page: Page, cell: string) {
  await expect.poll(async () => (await tabsOfCell(page, cell)).keys).toContain(DRAFT);
  await expect(noDiscardDialog(page)).toHaveCount(0);
  await expect(shownFrame(page, cell).getByTestId("file-save-state")).toHaveAttribute(
    "data-state",
    "error",
  );
}

/** The edit survived, its tab in `cell`: its text, the unsaved dot in place of ✕, and the guard
 *  on both closes. */
async function expectEditKept(page: Page, step: string, cell = DRAFT) {
  await test.step(`the edit survives: ${step}`, async () => {
    await expect(editor(page)).toContainText(TYPED);
    const frame = shownFrame(page, cell);
    const close = frame.locator("[data-tile-controls]").getByRole("button", {
      name: "Unsaved, close",
    });
    await expect(close).toBeVisible();
    await expect(frame.getByRole("button", { name: "Close draft.md" })).toHaveCount(0);
    const dot = await close.locator("[data-tile-tab-dot]").boundingBox();
    expect(dot).not.toBeNull();
    expect(Math.round(dot!.width)).toBe(6);
    expect(Math.round(dot!.height)).toBe(6);

    await close.click();
    await expectCloseRefused(page, cell);

    await focusTab(page, cell, "draft.md");
    // ⌘W is the Command key on every platform: the app's close chord never takes Ctrl.
    await page.keyboard.press("Meta+w");
    await expectCloseRefused(page, cell);
    await expect(editor(page)).toContainText(TYPED);
  });
}

test("an edit in a Markdown tile survives focus, split, move, close and keep-alive @p0", async ({
  page,
}) => {
  test.setTimeout(180_000);
  // The editor saves a dirty buffer when it loses focus; the draft's writes are refused, so the
  // edit stays unsaved through every step.
  await openFileTiles(page, split("row", [leaf(DRAFT), leaf(SIDE), leaf(INBOX)]), FILES, {
    refuseWrites: true,
  });
  const draft = shownFrame(page, DRAFT);
  await expect(draft.getByText("The first paragraph.")).toBeVisible({ timeout: 30_000 });

  await editSource(page, DRAFT, "draft.md");
  await expect(editor(page)).toContainText("The first paragraph.");
  await editor(page).click();
  await page.keyboard.type(TYPED);
  await expect(draft.getByTestId("file-save-state")).toBeVisible();
  await expectEditKept(page, "typed");

  // Another tile focused.
  await focusTab(page, SIDE, "side.md");
  await expectEditKept(page, "another tile focused");

  // A split: a second tab of the side tile goes off into a tile of its own.
  await focusTab(page, SIDE, "side.md");
  expect(await openKey(page, NOTES)).toBe(true);
  await expect.poll(async () => (await tabsOfCell(page, SIDE)).keys).toEqual([SIDE, NOTES]);
  await shownFrame(page, SIDE).locator(`[data-tile-tab="${NOTES}"] [role="tab"]`).click({
    button: "right",
  });
  await page.getByRole("menuitem", { name: "Split Right" }).click();
  await expect
    .poll(async () => leavesOf(await shownTree(page), [DRAFT, SIDE, NOTES, INBOX]))
    .toEqual([DRAFT, SIDE, NOTES, INBOX]);
  await expectEditKept(page, "a split");

  // A sibling moved: the notes tab joins the inbox's tile.
  await shownFrame(page, NOTES).locator(`[data-tile-tab="${NOTES}"] [role="tab"]`).click({
    button: "right",
  });
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page
    .locator("[data-tile-move-menu]")
    .getByRole("menuitem", { name: await groupName(page, INBOX), exact: true })
    .click();
  await expect.poll(async () => (await tabsOfCell(page, INBOX)).keys).toContain(NOTES);
  await expect
    .poll(async () => leavesOf(await shownTree(page), [DRAFT, SIDE, NOTES, INBOX]))
    .toEqual([DRAFT, SIDE, INBOX]);
  await expectEditKept(page, "a sibling moved");

  // A sibling closed.
  await shownFrame(page, SIDE).getByRole("button", { name: "Close side.md" }).click();
  await expect
    .poll(async () => leavesOf(await shownTree(page), [DRAFT, SIDE, INBOX]))
    .toEqual([DRAFT, INBOX]);
  await expectEditKept(page, "a sibling closed");

  // The dirty tile itself split: with a second tab beside it, the draft's own tab splits off
  // into a tile of its own, and the tile it left takes the other tab's name.
  await focusTab(page, DRAFT, "draft.md");
  expect(await openKey(page, OTHER)).toBe(true);
  await expect.poll(async () => (await tabsOfCell(page, DRAFT)).keys).toEqual([DRAFT, OTHER]);
  const draftTab = (cell: string) =>
    shownFrame(page, cell).locator(`[data-tile-tab="${DRAFT}"] [role="tab"]`);
  await draftTab(DRAFT).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Right" }).click();
  await expect
    .poll(async () => leavesOf(await shownTree(page), [OTHER, DRAFT, INBOX]))
    .toEqual([OTHER, DRAFT, INBOX]);
  await expect.poll(async () => (await tabsOfCell(page, DRAFT)).keys).toEqual([DRAFT]);
  await expectEditKept(page, "the dirty tile split");

  // The dirty tile itself moved: its only tab joins the inbox's tile, named for the notes tab it
  // shows, and its tile closes.
  await draftTab(DRAFT).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to", exact: true }).click();
  await page
    .locator("[data-tile-move-menu]")
    .getByRole("menuitem", { name: await groupName(page, INBOX), exact: true })
    .click();
  await expect.poll(async () => (await tabsOfCell(page, INBOX)).keys).toContain(DRAFT);
  await expect
    .poll(async () => leavesOf(await shownTree(page), [OTHER, DRAFT, INBOX]))
    .toEqual([OTHER, INBOX]);
  await expectEditKept(page, "the dirty tile moved", INBOX);

  // And split back out of the inbox's tile, for the keep-alive below.
  await draftTab(INBOX).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Split Right" }).click();
  await expect
    .poll(async () => leavesOf(await shownTree(page), [OTHER, DRAFT, INBOX]))
    .toEqual([OTHER, DRAFT, INBOX]);
  await expect.poll(async () => (await tabsOfCell(page, INBOX)).keys).not.toContain(DRAFT);
  await expectEditKept(page, "the dirty tab split out of another tile");

  // Keep-alive past its cap: the draft and 15 other bodies shown, then all hidden at once.
  const fillers = FILLERS.map(docKey);
  const grid = [DRAFT, ...fillers];
  await writeLayout(
    page,
    TEAM_KEY,
    split(
      "column",
      [0, 1, 2, 3].map((row) => split("row", grid.slice(row * 4, row * 4 + 4).map(leaf))),
    ),
  );
  for (const key of fillers)
    await expect(page.locator(`[data-tile-body="${key}"][data-tile-shown="true"]`)).toHaveCount(1);
  await writeLayout(page, TEAM_KEY, leaf(INBOX));
  // The inbox's tile shows the notes tab moved into it.
  await expect(shownFrame(page, INBOX)).toHaveCount(1);
  await expect(page.locator(`[data-tile-body="${DRAFT}"]`)).toHaveAttribute(
    "data-tile-shown",
    "false",
  );
  // The cap evicts the fillers shown least recently; the dirty draft is kept, hidden.
  await expect
    .poll(() =>
      page.evaluate(
        (keys) => keys.filter((k) => document.querySelector(`[data-tile-body="${k}"]`)).length,
        fillers,
      ),
    )
    .toBeLessThan(15);
  await expect(editor(page)).toContainText(TYPED);
  await writeLayout(page, TEAM_KEY, split("row", [leaf(DRAFT), leaf(INBOX)]));
  await expect(page.locator(`[data-tile-body="${DRAFT}"]`)).toHaveAttribute(
    "data-tile-shown",
    "true",
  );
  await expectEditKept(page, "keep-alive past its cap");
});

/** The offset of the scrolling part of `key`'s body. */
const scrollOf = (page: Page, key: string) =>
  page.evaluate((key) => {
    const body = document.querySelector(`[data-tile-body="${key}"]`);
    const scroller = [...(body?.querySelectorAll<HTMLElement>("*") ?? [])].find(
      (el) =>
        el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY),
    );
    return scroller?.scrollTop ?? -1;
  }, key);

test("each Markdown tile keeps its own scroll as focus moves between them @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const LEFT = docKey("left.md");
  const RIGHT = docKey("right.md");
  await openFileTiles(page, split("row", [leaf(LEFT), leaf(RIGHT)]), {
    "left.md": longMarkdown("Left", "kettles"),
    "right.md": longMarkdown("Right", "ribbons"),
  });
  await expect(shownFrame(page, LEFT).getByText("Paragraph 2 about kettles.")).toBeVisible({
    timeout: 30_000,
  });
  await expect(shownFrame(page, RIGHT).getByText("Paragraph 2 about ribbons.")).toBeVisible();

  for (const [cell, by] of [
    [LEFT, 400],
    [RIGHT, 1200],
  ] as const) {
    const box = (await shownFrame(page, cell).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, by);
    await expect.poll(() => scrollOf(page, cell)).toBeGreaterThan(by / 2);
    // WebKit's wheel scroll is smooth: wait for it to stop before reading the offset to keep.
    let last = Number.NaN;
    await expect
      .poll(
        async () => {
          const now = await scrollOf(page, cell);
          const still = now === last;
          last = now;
          return still;
        },
        { intervals: [250] },
      )
      .toBe(true);
  }
  const left = await scrollOf(page, LEFT);
  const right = await scrollOf(page, RIGHT);
  expect(Math.abs(left - right)).toBeGreaterThan(100);

  for (const [cell, name] of [
    [LEFT, "left.md"],
    [RIGHT, "right.md"],
    [LEFT, "left.md"],
    [RIGHT, "right.md"],
  ] as const) {
    await focusTab(page, cell, name);
    // A click on the tile's text, where it is now, focuses it too.
    const box = (await shownFrame(page, cell).boundingBox())!;
    await page.mouse.click(box.x + 60, box.y + box.height / 2);
    await expect.poll(() => focusedCell(page)).toBe(cell);
    expect(Math.abs((await scrollOf(page, LEFT)) - left)).toBeLessThanOrEqual(1);
    expect(Math.abs((await scrollOf(page, RIGHT)) - right)).toBeLessThanOrEqual(1);
  }
});
