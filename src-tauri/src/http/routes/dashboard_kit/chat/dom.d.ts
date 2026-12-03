// SPDX-License-Identifier: MIT
// Types for dom.js's `insertUndoable`, the one helper the app's React composers import.
/** `text` over the textarea's start..end as the browser's own edit (⌘Z takes it back); the value is written instead when the browser won't. Focuses the box and leaves the caret after the text. */
export function insertUndoable(box: HTMLTextAreaElement, start: number, end: number, text: string): void;
