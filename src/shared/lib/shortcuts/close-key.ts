// SPDX-License-Identifier: MIT
import { isMac } from "./keystroke";

/** The key that closes a focused tab or item: Delete, or Backspace on macOS. */
export function isCloseKey(e: Pick<KeyboardEvent, "key">): boolean {
  return e.key === "Delete" || (e.key === "Backspace" && isMac());
}
