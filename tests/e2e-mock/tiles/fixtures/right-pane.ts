// SPDX-License-Identifier: MIT
import { expect, type Page } from "@playwright/test";

/** Opens the right pane, as ⌘J does, once the launch has restored the window's layout, and waits
 *  for the pinned edge's rail: it draws only while the pane is open, as a hidden pane shows no
 *  icons at all. A restore that lands after the open hides the pane again, so the open repeats
 *  until the rail stays. */
export async function openRightPane(page: Page): Promise<void> {
  await expect(async () => {
    await page.evaluate(() => {
      const store = window.__stores!.useViewerStore.getState();
      if (!store.stateLoaded || !store.terminalLayout.hydrated) throw new Error("not restored");
      if (!store.rightPaneOpen) store.toggleRightPane();
    });
    await expect(page.getByRole("complementary", { name: "Pinned" })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 20_000 });
}
