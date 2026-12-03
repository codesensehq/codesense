// SPDX-License-Identifier: MIT
// Types for emoji-shortcodes.js, the `:` shortcode list the app's composers and the Inbox pane share.
import type { EmojiPick } from "./emoji-picker.js";

export interface EmojiShortcodesOptions {
  /** Resolves to the kit's emoji data (`/kit/v1/emoji.json`, parsed); read when a shortcode's `:` is typed and kept. A failed read is tried again on a new shortcode. */
  load: () => Promise<unknown>;
  /** A pick replaced the shortcode with the emoji (and a space when nothing follows); the textarea's value and caret are already set. The insert is the browser's own edit (⌘Z takes it back), so it also fires one `input` event on the textarea, which a page handling both sees twice. */
  onInsert?: (value: string, item: EmojiPick) => void;
  /** The skin tone the rows show and a pick inserts, 0 (default) to 5 (dark). */
  tone?: () => number;
  /** Where the list and its status line go: a positioned element the list sits above, at `--cs-sc-inset` from its left. The textarea's parent when null or unset. The host may set `--cs-gif-room` (the most height the list may take), and a short composer `--cs-sc-row: 24px`, `--cs-sc-glyph: 16px` and `--cs-sc-foot: none`. */
  host?: HTMLElement | null;
  /** Link `/kit/v1/chat.css` once per page (every rule under `.cs-emoji`). Default `true`. */
  styles?: boolean;
}
export interface EmojiShortcodes {
  root: HTMLElement;
  isOpen(): boolean;
  close(): void;
  destroy(): void;
}
export function mountEmojiShortcodes(
  box: HTMLTextAreaElement,
  options: EmojiShortcodesOptions,
): EmojiShortcodes;
