// SPDX-License-Identifier: MIT
/**
 * Following an agent: the person's own ask ("Follow <agent>" on its face) to see it work. While
 * they follow it, the tile it works in is shown to them, and shown again each time it moves on to
 * another tile or tab, switching the workspace when it must. Their keyboard focus stays where it
 * was. Any click of theirs, or Esc, ends it; an agent's own dispatched events never do.
 *
 * It moves the view only because the person asked (D48): no agent can start it.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { getViewerState } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { recordContextChange } from "@/features/viewer/lib/context-switch";
import { openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";

import { readTileHome } from "./presence-location";
import { usePresenceStore } from "./presence-store";

/** The agent session the person follows, if any. */
export const usePresenceFollow = create<{ session: string | null }>(() => ({ session: null }));

/** The person follows `session`'s agent. */
export function followAgent(session: string): void {
  usePresenceFollow.setState({ session });
}

/** The person stops following. */
export function stopFollowing(): void {
  usePresenceFollow.setState({ session: null });
}

/**
 * Carries out following: shows the followed agent's tile as it moves, and ends on the person's
 * click or Esc. `isPerson` tells their input from dispatched events (trusted only). Mount once.
 */
export function useFollowAgent(
  isPerson: (event: Event) => boolean = (event) => event.isTrusted,
): void {
  const following = usePresenceFollow((s) => s.session);
  const tile = usePresenceStore((s) => (following ? (s.bySession[following]?.tile ?? null) : null));

  // Each new tile the agent works in is shown, as the person asked.
  useEffect(() => {
    if (!following || !tile) return;
    const home = readTileHome(tile);
    if (!home) return;
    // Its workspace becomes the shown one, as a tray pick would, but without taking focus.
    const workspaceId = home.workspaceId;
    if (workspaceId)
      recordContextChange("nav", () =>
        getViewerState().activateTrayWorkspace(home.teamKey, workspaceId),
      );
    openKeyInTiles(home.scopeId, home.tileKey, { focus: false });
  }, [following, tile]);

  // Their own click or Esc ends it.
  useEffect(() => {
    if (!following) return;
    const end = (event: Event) => {
      if (!isPerson(event)) return;
      if (event.type === "keydown" && (event as KeyboardEvent).key !== "Escape") return;
      stopFollowing();
    };
    document.addEventListener("pointerdown", end, true);
    document.addEventListener("keydown", end, true);
    return () => {
      document.removeEventListener("pointerdown", end, true);
      document.removeEventListener("keydown", end, true);
    };
  }, [following, isPerson]);
}
