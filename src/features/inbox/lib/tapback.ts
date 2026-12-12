// SPDX-License-Identifier: MIT
import {
  reactorNames,
  type ReactionGroup,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/reactions.js";

/** A reaction's emoji and who made it, as the kit groups them (`mine` is the viewer's). */
export type TapbackGroup = ReactionGroup;

/** The names a tapback lists, you first: "you", "Builder". */
export function tapbackNames(
  group: TapbackGroup,
  label: (reactor: string) => string,
  me = "human",
): string[] {
  return [
    ...(group.mine ? ["you"] : []),
    ...group.reactors.filter((reactor) => reactor !== me).map(label),
  ];
}

/** A tapback's accessible name: "👍 by you and Builder". */
export function tapbackLabel(
  group: TapbackGroup,
  label: (reactor: string) => string,
  me = "human",
): string {
  return `${group.emoji} by ${reactorNames(group, label, me)}`;
}

/** A tapback's count: shown only when more than one person used the emoji. */
export const tapbackCount = (group: TapbackGroup): number | null =>
  group.reactors.length > 1 ? group.reactors.length : null;

/**
 * The corner a tapback sits on: the top-left of your own (right-aligned) messages, the
 * top-right of everyone else's.
 */
export const tapbackCorner = (own: boolean | undefined): "top-left" | "top-right" =>
  own ? "top-left" : "top-right";
