// SPDX-License-Identifier: MIT
// Types for emoji-picker.js, the emoji picker the kit's Inbox pane (reactions) and the app's composers (inserting) share.
import type { EmojiToneable } from "./emoji-core.js";

export type EmojiCloseReason = "pick" | "escape" | "outside" | "close" | (string & {});
export interface EmojiPick {
  e: string;
  name: string;
  toneable: EmojiToneable;
}
export interface EmojiRecent {
  e: string;
  name: string;
  toneable?: EmojiToneable;
}
/** What Enter does, for the picker's foot; `pressed` sets a cell's aria-pressed, `note` the preview's second line. */
export interface EmojiHint {
  key?: string;
  note?: string;
  pressed?: boolean;
}
export interface EmojiPickerOptions {
  onPick?: (glyph: string, item: EmojiPick) => void;
  recents?: () => EmojiRecent[];
  tone?: () => number;
  onTone?: (tone: number) => void;
  hint?: (glyph: string | null) => EmojiHint | null | undefined;
  /** Resolves to the kit's emoji data (emoji.json, parsed). */
  load: () => Promise<unknown>;
  anchor?: Element | null | (() => Element | null | undefined);
  onClose?: (reason: EmojiCloseReason) => void;
  styles?: boolean;
}
export interface EmojiPicker {
  root: HTMLElement;
  open(): void;
  close(reason?: EmojiCloseReason): void;
  toggle(): void;
  isOpen(): boolean;
  cols(): number;
  setColumns(cols: number): void;
  refresh(): void;
  destroy(): void;
}
/** The columns of 36px cells that fit `width`: at least 1, at most `max` (16 by default). `chrome` is the picker's padding and gutter (40 by default; 0 for a width measured inside them). */
export function emojiColumns(width: number, options?: { max?: number; chrome?: number }): number;
export function mountEmojiPicker(el: Element, options: EmojiPickerOptions): EmojiPicker;
