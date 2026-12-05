// SPDX-License-Identifier: MIT
// Types for reactions.js, the reaction strip, chips and toggle the kit's Inbox pane and the app's agent and party chat rows share.
import type { EmojiToneable } from "./emoji-core.js";

/** [emoji, CLDR name, tone-able] */
export type ReactionEntry = [string, string, EmojiToneable];
export interface RawReaction {
  emoji: string;
  reactors?: string[];
}
export interface ReactionGroup {
  emoji: string;
  order: number;
  reactors: string[];
  mine: boolean;
  pending?: boolean;
  failed?: boolean;
}
export interface PendingReaction {
  mine: boolean;
  state: "pending" | "saved" | "failed";
  saved?: number;
  reason?: string;
}
export const QUICK_REACTIONS: ReactionEntry[];
export function quickReactions(recents: ReactionEntry[] | undefined, count: number): ReactionEntry[];
export function reactionGroups(
  reactions: RawReaction[] | undefined,
  me: string,
  pending?: Map<string, PendingReaction>,
): ReactionGroup[];
export function reactorNames(group: ReactionGroup, label: (reactor: string) => string, me?: string): string;
export function reactionChips(
  groups: ReactionGroup[],
  options: {
    key: string | number;
    label?: (reactor: string) => string;
    face?: ((reactor: string) => Node) | null;
    me?: string;
  },
): HTMLElement | null;
export function reactionBar(options: {
  label: string;
  key: string | number;
  recents?: ReactionEntry[];
}): HTMLElement;
export function fillStrip(bar: HTMLElement, options: { recents?: ReactionEntry[]; more?: boolean | (() => Node) }): void;
export function syncStrip(
  bar: HTMLElement,
  options: { mine: Set<string>; tone?: number; pickerOpen?: boolean },
): void;
export function stripEntry(button: HTMLElement): ReactionEntry;
export interface ToggleOptions {
  entry?: ReactionEntry | null;
  whose?: string;
}
export interface Reactions {
  groups(key: string | number, reactions: RawReaction[] | undefined): ReactionGroup[];
  mine(key: string | number, reactions: RawReaction[] | undefined): Set<string>;
  toggle(
    key: string | number,
    reactions: RawReaction[] | undefined,
    emoji: string,
    options?: ToggleOptions,
  ): Promise<void>;
  failure(
    key: string | number,
    reactions: RawReaction[] | undefined,
  ): { emoji: string; reason?: string } | null;
  retry(
    key: string | number,
    reactions: RawReaction[] | undefined,
    emoji: string,
    options?: ToggleOptions,
  ): void;
  settle(mark: number, keys: Set<string>): void;
  mark(): number;
  has(key: string | number): boolean;
}
export function createReactions(options: {
  me?: string;
  react: (key: string, emoji: string, remove: boolean) => Promise<unknown> | unknown;
  onChange?: () => void;
  onSettled?: () => void;
  announce?: (text: string) => void;
  onFail?: (reason: string, emoji: string) => void;
  remember?: (entry: ReactionEntry) => void;
}): Reactions;
