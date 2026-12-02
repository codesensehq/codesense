// SPDX-License-Identifier: MIT
/**
 * The surface of a tile whose live body is in another window: one tile, one live place. The tile
 * host draws it over the tile's skeleton (`renderSurface`), and it reads "Showing in window ‹n›"
 * with Bring here and Go to window.
 *
 * Bring here first moves the live body (`bringBody`). Only when that is committed, or the body is
 * already here, does it place the tile in this window's file through the store (`placeHere`). A
 * refusal (an unsaved edit, a move mid-attach) runs Go to window instead and leaves the group
 * file as it is; `locked` does nothing.
 *
 * Liveness is the window registry's owner map (the host's `TILE_OWNER_GATE`), never the group
 * file. "Window ‹n›" is the window's number from the window list.
 */
import { AppWindow } from "lucide-react";
import { useEffect, useState } from "react";

import { getActiveTeamKey } from "@/shared/lib/team-key";
import { AppButton } from "@/shared/components/app-button";
import { bringTileBody, focusTileBodyOwner } from "@/shared/windows/bring-body";
import { useTileOwner } from "@/shared/windows/tile-body-owner";
import { windowNumberOf } from "@/shared/windows/window-list";

import { openKeyInTiles } from "../lib/tile-key-actions";

/** What moving a live body into this window did. */
export type BringOutcome = "committed" | "already-here" | "refused" | "locked";

/** What the buttons do, named for the agent verbs that will do the same. */
export interface ShowingElsewhereSeams {
  /** The window body move: `tileKey`'s live body into this window. */
  bringBody(tileKey: string): Promise<BringOutcome>;
  /** `tile_move` with a window target: the tile placed in this window's file. */
  placeHere(tileKey: string): void;
  /** `tile_focus`: the window holding `tileKey`'s body, `label` when last read, comes forward. */
  goToWindow(tileKey: string, label: string): void;
  windowNumberOf(label: string): Promise<number | null>;
}

const SEAMS: ShowingElsewhereSeams = {
  bringBody: async (tileKey) => {
    const end = await bringTileBody(tileKey);
    return end.status === "already_here" ? "already-here" : end.status;
  },
  placeHere: (tileKey) => {
    const teamKey = getActiveTeamKey();
    if (teamKey) openKeyInTiles(teamKey, tileKey);
  },
  goToWindow: (tileKey) => focusTileBodyOwner(tileKey),
  windowNumberOf,
};

/** Runs Bring here for `tileKey`, live in the window `owner`. */
export async function bringHere(
  tileKey: string,
  owner: string,
  seams: ShowingElsewhereSeams = SEAMS,
): Promise<BringOutcome> {
  const outcome = await seams.bringBody(tileKey);
  if (outcome === "committed" || outcome === "already-here") seams.placeHere(tileKey);
  else if (outcome === "refused") seams.goToWindow(tileKey, owner);
  return outcome;
}

/** The tile host's `renderSurface`: the surface of the tile `key` another window holds. */
export function renderShowingElsewhere(key: string) {
  return <ShownElsewhere tileKey={key} />;
}

/** The surface of `tileKey` while another window holds it live. */
export function ShownElsewhere({ tileKey }: { tileKey: string }) {
  const owner = useTileOwner(tileKey);
  return owner ? <ShowingElsewhereBody tileKey={tileKey} owner={owner} /> : null;
}

/** "Showing in window ‹n›", for `tileKey` live in the window `owner`. */
export function ShowingElsewhereBody({
  tileKey,
  owner,
  seams = SEAMS,
}: {
  tileKey: string;
  owner: string;
  seams?: ShowingElsewhereSeams;
}) {
  const [number, setNumber] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    void seams.windowNumberOf(owner).then((n) => {
      if (live) setNumber(n);
    });
    return () => {
      live = false;
    };
  }, [owner, seams]);
  const where = number === null ? "another window" : `window ${number}`;
  // `data-tile-kind` opts the surface into pointer input: the tile host mount turns it off for
  // a tile body that holds no kind.
  return (
    <div data-tile-elsewhere={tileKey} data-tile-kind="" className="h-full w-full">
      <div
        role="group"
        aria-label={`Showing in ${where}`}
        className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <AppWindow size={24} className="text-muted-foreground" aria-hidden="true" />
        <p className="text-sm font-medium text-foreground">Showing in {where}</p>
        <div className="flex items-center gap-2">
          <AppButton size="sm" onClick={() => void bringHere(tileKey, owner, seams)}>
            Bring here
          </AppButton>
          <AppButton size="sm" variant="outline" onClick={() => seams.goToWindow(tileKey, owner)}>
            Go to window
          </AppButton>
        </div>
      </div>
    </div>
  );
}
