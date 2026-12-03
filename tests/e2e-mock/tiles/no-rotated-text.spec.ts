// SPDX-License-Identifier: MIT
import { expect, test, type Locator } from "@playwright/test";

import { leaf, mountTileHost, split } from "./fixtures/tile-host";
import { PIN_KEY } from "./t1-actions";

/**
 * No text is drawn sideways in a narrow window with tiles folded and a pin on the edge. A
 * folded tile's rail shows its front tab's icon and its tab count, with the tile's name as its
 * tooltip and in "Unfold <name>"; a pin shows its icon, its name its tooltip. Every text node
 * either draws reads across, with no rotation on it or any box above it.
 */

const TABS = ["ws-a", "ws-a2", "ws-a3"];

/** Each text node under `root` that is drawn sideways: its element's writing mode, or a rotation
 *  on the element or any box up to `root`. */
const sideways = (root: Locator) =>
  root.evaluateAll((roots) => {
    const turned = (el: Element) => {
      const style = getComputedStyle(el);
      if (style.writingMode !== "horizontal-tb") return `writing-mode ${style.writingMode}`;
      if (style.rotate !== "none" && style.rotate !== "0deg") return `rotate ${style.rotate}`;
      const t = style.transform;
      if (t !== "none") {
        const m = new DOMMatrixReadOnly(t);
        if (Math.abs(m.b) > 1e-6 || Math.abs(m.c) > 1e-6) return `transform ${t}`;
      }
      return null;
    };
    const found: string[] = [];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        for (let el = node.parentElement; el; el = el.parentElement) {
          const why = turned(el);
          if (why) found.push(`"${node.textContent.trim()}": ${why}`);
          if (el === root) break;
        }
      }
    }
    return found;
  });

test("folded rails and pins draw no rotated text; names are tooltips @p0", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const host = await mountTileHost(page, split("row", [leaf("ws-a"), leaf("ws-b"), leaf("ws-c")]), [
    ...TABS.slice(1),
    PIN_KEY,
  ]);
  await host.call("tabs", "ws-a", TABS, "ws-a2");
  await host.call("pin", PIN_KEY);
  await host.call("floor", true);
  await host.call("width", 600);

  const rail = page.locator('[data-tile-rail="ws-a"]');
  await expect(rail).toBeVisible();
  const pin = page.locator(`[data-pin="${PIN_KEY}"]`);
  await expect(pin).toBeVisible();

  // Nothing sideways, in the rail or on the edge.
  expect(await sideways(page.locator("[data-tile-rail]"))).toEqual([]);
  expect(await sideways(page.getByRole("complementary", { name: "Pinned" }))).toEqual([]);

  // The rail: the front tab's icon and the tile's count, its name only as tooltip and label.
  await expect(rail.locator("svg").first()).toBeVisible();
  await expect(rail.locator("[data-tile-rail-count]")).toHaveText("3");
  await expect(rail).toHaveText("3");
  await expect(rail).toHaveAccessibleName("Unfold docs/plans/ws-a2.md");
  const tip = (text: string) => page.getByRole("tooltip").filter({ hasText: text });
  await rail.focus();
  await expect(tip("docs/plans/ws-a2.md")).toHaveCount(1);

  // The pin: its icon, no caption, its name as tooltip on focus and on hover.
  await expect(pin.locator("[data-pin-caption]")).toHaveCount(0);
  await expect(pin).toHaveText("");
  await expect(pin).toHaveAccessibleName(/^Notes, pinned/);
  await pin.focus();
  await expect(tip("Notes")).toHaveCount(1);
  await expect(tip("docs/plans/ws-a2.md")).toHaveCount(0);
  await pin.blur();
  await expect(tip("Notes")).toHaveCount(0);
  await pin.hover();
  await expect(tip("Notes")).toHaveCount(1);
  await page.mouse.move(640, 400);

  // A click still unfolds the tile; in a window still too narrow the next smallest folds.
  await rail.click();
  await expect(rail).toHaveCount(0);
  await expect(page.locator('[data-tile-rail="ws-b"]')).toBeVisible();
  expect(await sideways(page.locator("[data-tile-rail]"))).toEqual([]);
});
