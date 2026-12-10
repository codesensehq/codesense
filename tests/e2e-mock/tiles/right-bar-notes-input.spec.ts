// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "./fixtures/terminal-renderer";

import { activeTeamKey } from "./fixtures/app-layout";
import { openRightPane } from "./fixtures/right-pane";

/**
 * The right bar with tiles on (`?tiles=on`): its rail shows on the right with Inbox and Notes,
 * the Notes pin docks the bar, and the note in it takes the pointer, typing and the wheel. The
 * docked bar's place is drawn after the body layer, so it must never take the body's input.
 * A window whose pins read empty while it still holds an older build's seeded record gets its
 * rail and defaults back.
 */

const TEAM_KEY = "acme/widgets:default";
const ORG = "acme/widgets";
const NOTES = "notes:scratch";
const INBOX = `inbox:${ORG}`;

/** The app on the team, with the window's state loaded. */
async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
    )
    .toBe(true);
  await openRightPane(page);
}

/** The rail, holding Inbox then Notes. */
async function expectRail(page: Page) {
  const rail = page.getByRole("complementary", { name: "Pinned" });
  await expect(rail).toBeVisible();
  await expect(rail.locator("[data-pin]")).toHaveCount(2);
  expect(
    await rail.locator("[data-pin]").evaluateAll((pins) => pins.map((p) => p.dataset.pin)),
  ).toEqual([INBOX, NOTES]);
  // On the window's right edge, 32 px wide.
  const box = (await rail.boundingBox())!;
  expect(box.width).toBe(32);
  expect(box.x + box.width).toBe(page.viewportSize()!.width);
  return rail;
}

/** Whether the topmost element at `point` is inside the Notes body. */
const hitsNotes = (page: Page, point: { x: number; y: number }) =>
  page.evaluate(
    ([x, y, key]) =>
      !!document.elementFromPoint(x, y)?.closest(`[data-tile-body="${CSS.escape(key)}"]`),
    [point.x, point.y, NOTES] as const,
  );

test("the docked Notes pin takes clicks, typing and the wheel @p1", async ({ page }) => {
  await open(page);
  const rail = await expectRail(page);
  await rail.locator(`[data-pin="${NOTES}"]`).click();

  const body = page.locator(`[data-tile-body="${NOTES}"]`);
  const newNote = body.getByRole("button", { name: /New note/ });
  await expect(newNote).toBeVisible();
  const at = (await newNote.boundingBox())!;
  expect(await hitsNotes(page, { x: at.x + at.width / 2, y: at.y + at.height / 2 })).toBe(true);
  await newNote.click();

  const editor = body.locator(".ProseMirror");
  await expect(editor).toBeVisible();
  const box = (await editor.boundingBox())!;
  expect(box.width).toBeGreaterThan(100);
  await editor.click();
  const lines = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of the note`);
  await page.keyboard.type(lines[0]);
  for (const line of lines.slice(1)) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(line);
  }
  await expect(editor).toContainText("line 60 of the note");
  // The keys went to the note, not to a terminal behind it.
  expect(
    await page.evaluate((key) => {
      const active = document.activeElement;
      return (
        !!active?.closest(`[data-tile-body="${CSS.escape(key)}"]`) && !active.closest(".xterm")
      );
    }, NOTES),
  ).toBe(true);

  // The wheel over the note scrolls the box that holds it, from its top.
  const scroller = (top?: number) =>
    body.evaluate((el, top) => {
      const editor = el.querySelector(".ProseMirror")!;
      for (let node = editor.parentElement; node && el.contains(node); node = node.parentElement) {
        if (node.scrollHeight <= node.clientHeight + 1) continue;
        if (!/auto|scroll/.test(getComputedStyle(node).overflowY)) continue;
        if (top !== undefined) node.scrollTop = top;
        return node.scrollTop;
      }
      return null;
    }, top);
  expect(await scroller(0)).toBe(0);
  const over = (await editor.boundingBox())!;
  await page.mouse.move(over.x + over.width / 2, Math.min(over.y + over.height / 2, 600));
  await page.mouse.wheel(0, 400);
  await expect.poll(() => scroller()).toBeGreaterThan(0);
});

test("a window whose pins read empty gets its rail and defaults back @p1", async ({ page }) => {
  await open(page);
  await expectRail(page);
  // An older build's record that the defaults were seeded; the mock's pins are the page's, so
  // the reload reads none, as a store that lost them would.
  await page.evaluate(
    (org) => localStorage.setItem(`codesense.pinned-edge.seeded:${org}:main`, "1"),
    ORG,
  );
  await page.reload();
  await expect.poll(() => activeTeamKey(page)).toBe(TEAM_KEY);
  await openRightPane(page);
  await expectRail(page);
});
