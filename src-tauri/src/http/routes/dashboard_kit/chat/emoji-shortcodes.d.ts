// SPDX-License-Identifier: MIT
// Types for emoji-shortcodes.js, the `:` shortcode list the app's composers and the Inbox pane share.
import type { EmojiPick } from "./emoji-picker.js";

export interface EmojiShortcodesOptions {
  /** Resolves to the kit's emoji data (emoji.json, parsed); read on the first shortcode and kept. */
  load: () => Promise<unknown>;
  /** A pick replaced the shortcode; the textarea's value and caret are already set. */
  onInsert?: (value: string, item: EmojiPick) => void;
  /** The skin tone, 0 (default) to 5 (dark). */
  tone?: () => number;
  /** Where the list goes; the textarea's parent by default. */
  host?: Element | null;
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
