// SPDX-License-Identifier: MIT
import { expect, test } from "@playwright/test";

/**
 * Every build carries its id (D90): Settings › General's About row shows it plainly as
 * `version · sha · features · UTC time`, and a click copies it with its branch and profile.
 * The mock backend answers `get_build_info` with a fixed id.
 */

test("the About row shows the build id and a click copies it @p1", async ({ page }) => {
  // What the click writes to the clipboard, kept on the page: no clipboard permission on either
  // engine.
  await page.addInitScript(() => {
    const w = window as unknown as { __copied?: string };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          w.__copied = text;
        },
        readText: async () => w.__copied ?? "",
      },
    });
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/");
  await expect
    .poll(
      () => page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
      { timeout: 60_000 },
    )
    .toBe(true);
  await page.evaluate(async () => {
    const { openSettingsTab } = await import("/src/features/settings/lib/open-settings-tab.ts");
    openSettingsTab("general");
  });
  const line = page.getByTestId("settings-about-build");
  await line.scrollIntoViewIfNeeded();
  await expect(line).toHaveText("0.1.1 · 6de0eff5f · browser-engine · 2026-12-10 22:00");
  await line
    .locator("xpath=ancestor::*[3]")
    .screenshot({ path: "test-results/build-id-about.png" });
  await line.click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __copied?: string }).__copied))
    .toBe(
      "CodeSense 0.1.1 · 6de0eff5f · browser-engine · 2026-12-10 22:00 UTC (branch integration/tiles-mw-memes, debug)",
    );
});
