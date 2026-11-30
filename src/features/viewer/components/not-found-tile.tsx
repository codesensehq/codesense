// SPDX-License-Identifier: MIT
/**
 * The body of a tile whose file is gone: moved or deleted by a change the app didn't see, such
 * as a sync. The group store keeps the ref, so the tile keeps its place and reads "Not found ·
 * ‹team/path›", with the one file of the same name in the team as a likely match. Open match puts
 * the match in its place, Find focuses the nav's search, and Remove closes it with Undo.
 *
 * `NotFoundOr` stands in front of a tile's own body and draws this one only while the group file's
 * head names the tile's ref as not found, so a gone file replaces only its own tile's body.
 */
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { AppButton } from "@/shared/components/app-button";
import { useNotFound, type NotFoundRow } from "@/shared/stores/not-found-store";

import { findInNav, openMatch, removeNotFound } from "../lib/not-found-actions";

/** What the buttons do, named for the agent verbs that will do the same. */
export interface NotFoundSeams {
  /** `tile_move`: the match in the gone file's place. */
  openMatch(ref: string, match: string): void;
  find(row: NotFoundRow): void;
  /** `tile_close`: the gone file's tab closes, with Undo. */
  remove(ref: string): void;
}

const SEAMS: NotFoundSeams = {
  openMatch: (ref, match) => void openMatch(ref, match),
  find: () => findInNav(),
  remove: (ref) => void removeNotFound(ref),
};

/** `children`, or the "Not found" body while the head names `tileKey` as not found. */
export function NotFoundOr({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  const row = useNotFound(tileKey);
  return row ? <NotFoundTile row={row} /> : children;
}

export function NotFoundTile({ row, seams = SEAMS }: { row: NotFoundRow; seams?: NotFoundSeams }) {
  const { match } = row;
  return (
    <div
      data-tile-not-found={row.ref}
      role="group"
      aria-label={`Not found: ${row.path}`}
      className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <TriangleAlert size={24} className="text-muted-foreground" aria-hidden="true" />
      <p className="text-sm font-medium break-all text-foreground">Not found · {row.path}</p>
      {match !== undefined && (
        <p className="text-xs break-all text-muted-foreground">Moved by a sync? A match: {match}</p>
      )}
      <div className="flex items-center gap-2">
        {match !== undefined && (
          <AppButton size="sm" onClick={() => seams.openMatch(row.ref, match)}>
            Open match
          </AppButton>
        )}
        <AppButton
          size="sm"
          variant={match === undefined ? "default" : "outline"}
          onClick={() => seams.find(row)}
        >
          Find
        </AppButton>
        <AppButton size="sm" variant="outline" onClick={() => seams.remove(row.ref)}>
          Remove
        </AppButton>
      </div>
    </div>
  );
}
