// SPDX-License-Identifier: MIT
import type { Page } from "@playwright/test";

/** Puts the caret at the start of the document in the focused editor. CodeMirror binds the start
 *  to ⌘↑ on macOS, where Home and Ctrl+Home don't move it in WebKit, and to Ctrl+Home elsewhere. */
export async function caretToDocStart(page: Page) {
  const onMac = await page.evaluate(() => /Mac/i.test(navigator.platform));
  await page.keyboard.press(onMac ? "Meta+ArrowUp" : "Control+Home");
}
