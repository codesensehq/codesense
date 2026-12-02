// SPDX-License-Identifier: MIT
// Types for emoji-core.js, the emoji helpers the kit's picker, the Inbox pane and the app's composers and chat rows share.
/** `0`: no skin tones; `1`: the tone follows the first code point; or the five toned variants, light to dark. */
export type EmojiToneable = 0 | 1 | string[];
export interface EmojiItem {
  /** The category's index in `EmojiData.groups`. */
  group: number;
  e: string;
  name: string;
  toneable: EmojiToneable;
  names: string[];
  tags: string[];
}
export interface EmojiGroup {
  key: string;
  label: string;
  items: EmojiItem[];
}
export interface EmojiData {
  list: EmojiItem[];
  groups: EmojiGroup[];
}
export function loadEmoji(read: () => Promise<unknown>): Promise<EmojiData>;
export function searchEmoji(data: EmojiData, query: string): EmojiItem[];
export function insertAt(
  value: string,
  start: number,
  end: number,
  text: string,
): { value: string; caret: number };
export function isLoneEmoji(text: string): boolean;
