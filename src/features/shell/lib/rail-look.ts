// SPDX-License-Identifier: MIT
/**
 * How the right edge's Notes, Inbox and Foreman buttons draw each state, and what each says to a
 * screen reader. A closed tile is a muted outline icon; one open in another tile is a foreground
 * icon with a dot under it; the focused one is an accent icon with a bar on the rail's edge. Every
 * colour is a theme token.
 */
import type { RailState } from "./pinned-edge-store";

export interface RailLook {
  /** The icon's text colour class. */
  icon: string;
  /** A 4 px accent dot under the icon. */
  dot: boolean;
  /** A 2 px accent bar on the rail's edge. */
  bar: boolean;
  /** The button's `aria-pressed`: it is the focused tile. */
  pressed: boolean;
  /** What the state says, for `aria-description`. */
  description: string;
}

const LOOKS: Record<RailState, RailLook> = {
  closed: {
    icon: "text-muted-foreground",
    dot: false,
    bar: false,
    pressed: false,
    description: "Not open",
  },
  elsewhere: {
    icon: "text-foreground",
    dot: true,
    bar: false,
    pressed: false,
    description: "Open in another tile",
  },
  focused: {
    icon: "text-accent",
    dot: false,
    bar: true,
    pressed: true,
    description: "Open, focused",
  },
};

export const railLook = (state: RailState): RailLook => LOOKS[state];

/** A rail button's accessible name: its tile, and where a press opens it. */
export const railName = (tile: string) => `${tile}, open in right area`;
