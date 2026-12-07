// SPDX-License-Identifier: MIT
// Types for emoji-core.js, the emoji helpers the kit's picker and shortcode list, the Inbox pane and the app's composers and chat rows share.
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
export function loadEmoji(read: () => Promise<unknown>, keep?: (glyph: string) => boolean): Promise<EmojiData>;
/** Every word (folded) is one of the item's name words, whole. */
export function namesAll(item: EmojiItem, words: string[]): boolean;
export function searchEmoji(data: EmojiData, query: string): EmojiItem[];
export function insertAt(
  value: string,
  start: number,
  end: number,
  text: string,
): { value: string; caret: number };
export function isLoneEmoji(text: string): boolean;
export function toneMark(tone: number): string;
export function withTone(emoji: string, tones: EmojiToneable, tone: number): string;
export function shortcodeAt(
  value: string,
  caret: number,
): { start: number; end: number; query: string } | null;
/** The colon's index when the text before the caret is a shortcode's colon with at most one letter after it, else -1. */
export function shortcodeOpening(value: string, caret: number): number;
export function shortcodeMatches(
  data: EmojiData,
  query: string,
  limit?: number,
): { item: EmojiItem; keyword: string | null; mark: [number, number] | null }[];
