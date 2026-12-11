// SPDX-License-Identifier: MIT
/**
 * One note edits at a time: the Notes tile showing the active note is its editor, and every
 * other note tile shows its own file read-only. A click or keystroke on a viewer makes its note
 * the active one, and this module carries that hand-off across the switch: the keys typed
 * between the click and the editor taking focus are kept, so the first key after the click lands
 * in the note.
 *
 * It also counts the note tiles on screen by note id, so a note switched to from inside the
 * editor (the list, a link, the switcher, a new note) opens as its own tab only when no tile
 * already shows it.
 */

import { hasCommandModifier } from "@/shared/lib/shortcuts/keystroke";

/** How long a hand-off waits for its editor before the keys it holds are let go. */
export const HANDOFF_WAIT_MS = 3000;

let pending: { id: string; text: string } | null = null;
let expiry: ReturnType<typeof setTimeout> | null = null;

/** Whether a key goes to the note: a printable character with no command modifier. */
function printable(event: KeyboardEvent): boolean {
  return event.key.length === 1 && !hasCommandModifier(event);
}

/** Whether focus is somewhere that takes its own typing: an input, a text area or an editor. */
function typingElsewhere(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return false;
  if (el.closest("[data-note-viewer]")) return false;
  return el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

function capture(event: KeyboardEvent): void {
  if (!pending || !printable(event) || typingElsewhere()) return;
  pending.text += event.key;
  event.preventDefault();
  event.stopPropagation();
}

function release(): void {
  pending = null;
  if (expiry !== null) clearTimeout(expiry);
  expiry = null;
  document.removeEventListener("keydown", capture, true);
}

/** Starts handing `id`'s viewer over to its editor: keys typed from now on are kept for it. */
export function beginNoteHandoff(id: string): void {
  if (pending?.id === id) return;
  release();
  pending = { id, text: "" };
  document.addEventListener("keydown", capture, true);
  expiry = setTimeout(release, HANDOFF_WAIT_MS);
}

/** The editor of `id` takes its hand-off: the keys typed since the click (maybe none), or null
 *  when no hand-off is waiting for this note. */
export function takeNoteHandoff(id: string): string | null {
  if (pending?.id !== id) return null;
  const typed = pending.text;
  release();
  return typed;
}

const shown = new Map<string, number>();

/** Counts a note tile showing `id` until the returned function is called. */
export function showNoteTile(id: string): () => void {
  shown.set(id, (shown.get(id) ?? 0) + 1);
  return () => {
    const left = (shown.get(id) ?? 1) - 1;
    if (left > 0) shown.set(id, left);
    else shown.delete(id);
  };
}

/** Whether a note tile shows `id`. */
export function isNoteTileShown(id: string): boolean {
  return shown.has(id);
}

/** For tests: forget every hand-off and shown tile. */
export function resetNoteTiles(): void {
  release();
  shown.clear();
}
