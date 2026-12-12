// SPDX-License-Identifier: MIT
/**
 * A window's claims on the tile bodies it shows and does not own. A tile that becomes visible
 * here while another window holds its body is claimed once (`window_claim_item`); the host draws
 * its skeleton while the claim is in flight, and the "Showing in window ‹n›" surface once it is
 * pending or refused. A committed claim needs nothing more: the owner-map push mounts the body.
 * A tile that stops being visible withdraws its claim (`window_claim_withdraw`).
 */
import { logger } from "@/shared/lib/logger";

import type { ClaimEnd } from "./window-slice";

/** What the claims read and call; the window's owner gate gives them. */
export interface TileClaimsDeps {
  /** This window holds `tile`'s body. */
  owns(tile: string): boolean;
  /** Tells the host which tiles' drawing changed. */
  tell(tiles: readonly string[]): void;
  /** `window_claim_item` for `tile`; null when nothing is claimed (the `tiles` flag is off, or
   *  the tile has no item key). */
  claim(tile: string): Promise<ClaimEnd | null>;
  withdraw(tile: string): Promise<void>;
}

/** A claim's place: in flight (the skeleton), waiting on the owner-map push that its commit
 *  sent (the skeleton still), or ended without the body (the surface). */
type Phase = "flight" | "landing" | "waiting";

export interface TileClaims {
  /** The host's report that `tile` turned visible here, or stopped. */
  visible(tile: string, visible: boolean): void;
  /** The host draws `tile`'s skeleton only: a claim of it is in flight. */
  claiming(tile: string): boolean;
  /** The owner map moved these tiles' owners. */
  ownersChanged(tiles: readonly string[]): void;
}

export function createTileClaims(deps: TileClaimsDeps): TileClaims {
  const claims = new Map<string, { phase: Phase; seq: number }>();
  /** The tiles the host reports visible here. */
  const shown = new Set<string>();
  let seq = 0;

  const set = (tile: string, phase: Phase | null) => {
    const before = claims.get(tile)?.phase ?? null;
    if (phase === null) claims.delete(tile);
    else claims.set(tile, { phase, seq: claims.get(tile)?.seq ?? seq });
    if ((before === "waiting" || before === null) !== (phase === "waiting" || phase === null))
      deps.tell([tile]);
  };

  const withdraw = (tile: string) =>
    deps
      .withdraw(tile)
      .catch((e) => logger.warn("windows", `claim of ${tile} not withdrawn: ${String(e)}`));

  const start = async (tile: string) => {
    const mine = ++seq;
    claims.set(tile, { phase: "flight", seq: mine });
    deps.tell([tile]);
    const current = () => claims.get(tile)?.seq === mine;
    let end: ClaimEnd;
    try {
      const asked = await deps.claim(tile);
      if (asked === null) {
        if (current()) set(tile, null);
        return;
      }
      end = asked;
    } catch (e) {
      logger.warn("windows", `claim of ${tile} failed: ${String(e)}`);
      end = { status: "refused", reason: "gone" };
    }
    // A withdraw or a newer claim ended this one's say over the drawing. A withdraw that
    // reached the host before this claim booked found nothing to drop, so a claim that ends
    // pending with no newer claim behind it is withdrawn again.
    if (!current()) {
      if (end.status === "pending" && !claims.has(tile)) void withdraw(tile);
      return;
    }
    if (end.status === "committed" || end.status === "already_here") {
      set(tile, deps.owns(tile) ? null : "landing");
    } else {
      set(tile, "waiting");
    }
  };

  return {
    visible(tile, visible) {
      const held = claims.get(tile);
      if (visible) shown.add(tile);
      else shown.delete(tile);
      if (visible) {
        if (held || deps.owns(tile)) return;
        void start(tile);
        return;
      }
      if (!held) return;
      set(tile, null);
      // A claim still asked for, in flight or pending, is withdrawn; a landed one is done.
      if (held.phase !== "landing") void withdraw(tile);
    },
    claiming(tile) {
      const phase = claims.get(tile)?.phase;
      return phase === "flight" || phase === "landing";
    },
    ownersChanged(tiles) {
      for (const tile of tiles) {
        const held = claims.get(tile);
        if (held?.phase === "landing" || (held && deps.owns(tile))) set(tile, null);
        // A body taken from a tile shown here (another window's Bring here) is claimed back,
        // and waits while the taker shows it.
        else if (!held && shown.has(tile) && !deps.owns(tile)) void start(tile);
      }
    },
  };
}
