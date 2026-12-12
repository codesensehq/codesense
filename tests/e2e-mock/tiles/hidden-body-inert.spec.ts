// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { activeTeamKey, holdLayout, writeLayout } from "./fixtures/app-layout";
import { leaf, split, type SavedNode } from "./fixtures/tile-host";

/**
 * A workspace the window no longer draws, with tiles on (`?tiles=on`): a start lands on the
 * Foreman workspace, and a written layout leaves the content workspace out of the tree. Its body
 * stays mounted at its last size, hidden and inert: a control in it that draws itself visible
 * takes neither focus nor a click. The rest guard the hidden body's contract, which its hidden
 * visibility and pointer events already keep: no shown frame, nothing in the accessibility tree,
 * the tiles over it take their own clicks, and Tab never enters it.
 */

const TEAM_KEY = "acme/widgets:default";
const CONTENT_WS = "generic:/mock/users/4242/orgs/acme/widgets/default/content";
const NOTES = "notes:scratch";
const INBOX = "inbox:acme/widgets";
const FOREMAN: string = JSON.parse(
  readFileSync(new URL("../../../src/shared/lib/foreman-workspace.json", import.meta.url), "utf8"),
).id;
const TREE: SavedNode = split("row", [leaf(NOTES), leaf(INBOX)]);

const body = (page: Page, key: string) => page.locator(`[data-tile-body="${key}"]`);

async function open(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await expect
    .poll(
      () =>
        page.evaluate((teamKey) => {
          const s = window.__stores?.useViewerStore.getState();
          if (!s?.stateLoaded || !s.terminalLayout.hydrated) return null;
          return s.activeWorkspace[teamKey] ?? null;
        }, TEAM_KEY),
      { timeout: 60_000 },
    )
    .toBe(FOREMAN);
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, TREE);
  await expect(body(page, NOTES)).toHaveAttribute("data-tile-shown", "true");
  await expect(body(page, INBOX)).toHaveAttribute("data-tile-shown", "true");
  await expect(body(page, CONTENT_WS)).toHaveAttribute("data-tile-shown", "false");
}

/** The keys of the bodies the window holds, by whether they are shown. */
const bodiesByShown = (page: Page) =>
  page.locator("[data-tile-body]").evaluateAll((els) =>
    els.map((el) => ({
      key: el.getAttribute("data-tile-body")!,
      shown: el.getAttribute("data-tile-shown") === "true",
      inert: (el as HTMLElement).inert,
    })),
  );

test("a hidden body is inert, so nothing in it takes focus, and a shown one is not @p1", async ({
  page,
}) => {
  await open(page);
  // A control in the hidden body that draws itself visible takes neither focus nor a click.
  const probe = await body(page, CONTENT_WS).evaluate((el) => {
    const button = document.createElement("button");
    button.textContent = "probe";
    button.style.cssText =
      "position:absolute;left:0;top:0;width:40px;height:40px;visibility:visible;pointer-events:auto;z-index:2147483647";
    el.append(button);
    button.focus();
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + 20, box.y + 20) === button;
    const focused = document.activeElement === button;
    button.remove();
    return { focused, hit };
  });
  expect(probe).toEqual({ focused: false, hit: false });

  const bodies = await bodiesByShown(page);
  expect(bodies.filter((b) => !b.shown).map((b) => b.key)).toContain(CONTENT_WS);
  expect(bodies.filter((b) => b.shown).length).toBeGreaterThan(0);
  for (const b of bodies) expect(b.inert, b.key).toBe(!b.shown);
});

test("a workspace out of the tree keeps its hidden body at its last size, with no shown frame and nothing in the accessibility tree @p1", async ({
  page,
}) => {
  await open(page);
  const hidden = body(page, CONTENT_WS);
  // Kept at its last size, not folded to nothing.
  const box = await hidden.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(0);
  await expect(
    page.locator(`[data-tile-shown="true"] [data-tile-frame="${CONTENT_WS}"]`),
  ).toHaveCount(0);
  expect((await hidden.ariaSnapshot()).trim()).toBe("");
});

test("the tiles over a hidden body take their own clicks, and Tab never enters it @p1", async ({
  page,
}) => {
  await open(page);
  for (const key of [NOTES, INBOX, FOREMAN]) {
    const shown = body(page, key);
    const box = (await shown.boundingBox())!;
    const hit = await page.evaluate(
      ([x, y]) =>
        document
          .elementFromPoint(x, y)
          ?.closest("[data-tile-body]")
          ?.getAttribute("data-tile-body"),
      [box.x + box.width / 2, box.y + box.height / 2] as const,
    );
    expect(hit).toBe(key);
  }
  // A real click on a shown tile's tab lands in that tile.
  await body(page, INBOX).locator(`[data-tile-tab="${INBOX}"] [role="tab"]`).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.activeElement?.closest("[data-tile-body]")?.getAttribute("data-tile-body"),
      ),
    )
    .toBe(INBOX);
  // Tab walks the window and never stops in a hidden body.
  const stops = new Set<string>();
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      return {
        hidden: !!el?.closest('[data-tile-shown="false"]'),
        name: el
          ? `${el.tagName}:${el.getAttribute("aria-label") ?? el.textContent?.slice(0, 20)}`
          : "",
      };
    });
    expect(at.hidden).toBe(false);
    stops.add(at.name);
  }
  expect(stops.size).toBeGreaterThan(5);
});
