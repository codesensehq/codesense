// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

/**
 * ⌘I, as the person presses it where focus is: ⌘ on a Mac; off a Mac (the Chromium project's
 * browser reads as Windows) Ctrl+I, which a terminal lifts to Ctrl+Shift+I as ⌃I is Tab there.
 */
export async function flipKey(page: Page): Promise<void> {
  const { mac, terminal } = await page.evaluate(() => ({
    mac: navigator.platform.startsWith("Mac"),
    terminal: document.activeElement?.closest(".xterm") != null,
  }));
  await page.keyboard.press(mac ? "Meta+I" : terminal ? "Control+Shift+I" : "Control+I");
}
