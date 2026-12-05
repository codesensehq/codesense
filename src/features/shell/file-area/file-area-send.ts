// SPDX-License-Identifier: MIT
/**
 * Send to workspace: the file area's shown tab goes to a workspace, by name, instead of by drag.
 * The list is main's workspaces (the one showing marked "here") then "Right · ‹name›" and
 * "Bottom · ‹name›" for the open slots. It lands as a drag does:
 * - in the workspace main is showing, as a new tile at its right edge, as Open to the Side does;
 * - in any other workspace, as a tab of its last-focused tile, which brings a main workspace that
 *   is not showing on screen first, since the person picked it by name.
 * Each is one layout step in the target workspace's tree, so its layout undo reverses it and the
 * file returns to the area (`file-area.ts`).
 *
 * Only what a workspace tile can hold is sent: Settings and machine settings apply to the app or
 * the Mac, so they open in the area only and say why (`sendRefusalOf`), keyed on the surface's
 * kind, not on how it opened.
 */
import { useMemo } from "react";

import { pillLabelNow } from "@/features/viewer/components/workspace-pill";
import {
  openKeyAsNewTile,
  tileKeysOn,
  tileNameOf,
  tryOpenKeyInTiles,
  undoTileLayout,
} from "@/features/viewer/lib/tile-key-actions";
import { oneShotRequest } from "@/features/viewer/lib/one-shot-request";
import {
  BOTTOM_AREA,
  isMainSlot,
  isTerminalSplitShown,
} from "@/features/viewer/lib/terminal-column";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { postStatusLine } from "@/shared/stores/status-line-store";
import {
  boundWorkspaceIds,
  useViewerStore,
  type ViewerState,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { RIGHT_AREA } from "../lib/right-area";
import { useSlotAreas } from "../slots/slot-areas";
import { sendFileAreaTabAway } from "./file-area";

/** Why Settings opens in the file area only. */
export const SETTINGS_REFUSAL = "Settings apply to the whole app, so they open here only.";
/** Why machine settings open in the file area only. */
export const MACHINES_REFUSAL = "Machine settings apply to this Mac, so they open here only.";
/** Why any other page the app draws opens in the file area only. */
const PAGE_REFUSAL = "This page belongs to the whole app, so it opens here only.";

const REFUSALS: Readonly<Record<string, string>> = {
  "virtual://settings": SETTINGS_REFUSAL,
  "virtual://machines": MACHINES_REFUSAL,
};

/** Why the tab `key` can't go to a workspace, or null when it can: a page the app draws belongs
 *  to no workspace. */
export function sendRefusalOf(key: string): string | null {
  const ref = tileRefOfKey(key);
  return ref?.kind === "page" ? (REFUSALS[ref.path] ?? PAGE_REFUSAL) : null;
}

/** Says on the status line why the tab `key` can't go, as a refused ⇧⌘S does. False when it can. */
export function sayWhySendRefused(key: string): boolean {
  const refusal = sendRefusalOf(key);
  if (refusal) postStatusLine({ kind: "info", text: refusal });
  return refusal !== null;
}

/** One row of the Send list. */
export interface SendDestination {
  /** The row's text. */
  label: string;
  /** The tile scope the file lands in: the team's foreground, or a slot workspace's own tree. */
  scope: string;
  /** The workspace it is sent to. */
  workspaceId: string;
  /** In main's workspaces (the foreground), else in a slot. */
  group: "main" | "slot";
  /** The workspace main is showing. */
  here: boolean;
}

const slotOpen = (s: ViewerState, area: string): boolean =>
  area === RIGHT_AREA ? s.rightPaneOpen : isMainSlot(s) && isTerminalSplitShown(s);

/** The rows of the Send list for `teamKey`: main's workspaces, then the open slots'. */
export function sendDestinationsOf(
  s: ViewerState,
  bindings: Readonly<Record<string, string>>,
  teamKey: string,
): SendDestination[] {
  const all = s.workspaces[teamKey] ?? [];
  const bound = boundWorkspaceIds(s, teamKey);
  const showing = s.activeWorkspace[teamKey];
  const rows: SendDestination[] = all
    .filter((ws) => !bound.has(ws.id))
    .map((ws) => ({
      label: pillLabelNow(ws),
      scope: teamKey,
      workspaceId: ws.id,
      group: "main",
      here: ws.id === showing,
    }));
  const slots: ReadonlyArray<readonly [string, string]> = [
    [RIGHT_AREA, "Right"],
    [BOTTOM_AREA, "Bottom"],
  ];
  for (const [area, name] of slots) {
    const scope = bindings[area];
    const ws: Workspace | undefined = scope
      ? all.find((w) => workspaceKey(teamKey, w) === scope)
      : undefined;
    if (!scope || !ws || !slotOpen(s, area)) continue;
    rows.push({
      label: `${name} · ${pillLabelNow(ws)}`,
      scope,
      workspaceId: ws.id,
      group: "slot",
      here: false,
    });
  }
  return rows;
}

/** The Send list for `teamKey`, as it is now and as it changes. */
export function useSendDestinations(teamKey: string | null): SendDestination[] {
  const bindings = useSlotAreas((s) => s.bindings);
  // The rows as text, so a change to anything else in the store redraws nothing.
  const rows = useViewerStore((s) =>
    JSON.stringify(teamKey ? sendDestinationsOf(s, bindings, teamKey) : []),
  );
  return useMemo(() => JSON.parse(rows) as SendDestination[], [rows]);
}

/**
 * Sends the area's tab `key` to `to`, by the placement rules above, and says where it went, with
 * Undo. False, the file staying in the area, when the tab is refused (its reason is said), the
 * tiles are off, or nothing took it.
 */
export function sendFileAreaTab(teamKey: string, key: string, to: SendDestination): boolean {
  if (sayWhySendRefused(key) || !tileKeysOn()) return false;
  const name = tileNameOf(teamKey, key);
  const store = useViewerStore.getState();
  // A main workspace that is not showing comes on screen first, as the person picked it by name.
  if (to.group === "main" && !to.here) store.switchWorkspace(teamKey, to.workspaceId);
  const asTile = to.group === "main" && to.here && openKeyAsNewTile(to.scope, key) !== null;
  const opened =
    asTile || tryOpenKeyInTiles(to.scope, key, { carry: true, into: to.workspaceId }) === "opened";
  if (!opened) return false;
  sendFileAreaTabAway(key);
  postStatusLine({
    kind: "undo",
    text: `Sent ${name} to ${to.label}`,
    action: { label: "Undo", run: () => void undoTileLayout(to.scope) },
  });
  return true;
}

/** A request for the Send list under the area's shown tab, from outside its bar (⇧⌘S). */
const sendListRequests = oneShotRequest<Record<string, never>>();

export const useSendListRequest = sendListRequests.store;

/** Takes the pending request for the Send list, once. */
export function takeSendListRequest(): boolean {
  return sendListRequests.take(() => true) !== null;
}

/** ⇧⌘S: asks the area to open the Send list under its shown tab. False with no tab to send,
 *  so the key does nothing. */
export function requestSendList(): boolean {
  if (useViewerStore.getState().fileArea.active === null) return false;
  sendListRequests.ask({});
  return true;
}
