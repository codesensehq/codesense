// SPDX-License-Identifier: MIT
/**
 * Whether this window is closing, and the notice an unsaved edit shows when a close or a
 * move refuses it. A leaf: the viewer store reads it, and `return-check.ts` sets it.
 *
 * A window is closing from its clean answer to a return check until the registry cancels the
 * round: no edit may start then, since Rust may destroy the window at any moment.
 */

/** The notice for one item with an unsaved edit. */
export const FINISH_OR_DISCARD_EDIT = "Finish or discard your edit first (Done · Esc)";

/** The notice for several. */
export const FINISH_OR_DISCARD_EDITS = "Finish or discard your edits first (Done · Esc)";

let closing = false;

/** Whether this window answered a return check clean and the round has not been cancelled. */
export function isWindowClosing(): boolean {
  return closing;
}

export function setWindowClosing(next: boolean): void {
  closing = next;
}
