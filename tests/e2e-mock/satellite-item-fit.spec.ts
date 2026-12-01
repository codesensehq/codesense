// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

/**
 * A satellite holding one dashboard tab (`?window=<label>&item=<path>`, the mock registry's
 * satellite slice) shows it full-window under its caption bar, with the app's real styles. The
 * item is a size container: a short window trims the caption bar to 24 px and hides the team
 * label; a tall one keeps the full bar, and the item fills the window either way.
 */

const DASHBOARD = "dashboards/story.html";

for (const [height, caption, team] of [
  [600, "24px", "hidden"],
  [800, "32px", "shown"],
] as const) {
  test(`a dashboard tab at ${height} px of height: caption ${caption}, team label ${team}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height });
    await page.goto(`/?window=pane-fit&item=${DASHBOARD}`);
    const item = page.locator("[data-satellite-item]");
    await expect(item).toBeVisible();
    const bar = item.locator("[data-satellite-caption]");
    await expect(bar).toContainText("story.html");
    await expect.poll(() => bar.evaluate((node) => getComputedStyle(node).height)).toBe(caption);
    const label = item.locator("[data-satellite-team]");
    await expect(label).toBeAttached();
    if (team === "hidden") await expect(label).toBeHidden();
    else await expect(label).toBeVisible();
    const box = await item.boundingBox();
    expect(box?.height).toBe(height);
    expect(box?.width).toBe(1000);
  });
}
