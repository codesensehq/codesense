// SPDX-License-Identifier: MIT
/**
 * Where a Live row's session is: the tab, the workspace holding it, the slot area drawing that
 * workspace (the primary area, `main`, when none is bound), or the other window holding it.
 * `selectSessionPlace` is pure over a {@link PlaceInput}; `readPlaceInput` reads that input from
 * the stores at the moment of a click, so a resolver never works from a stale render.
 *
 * A tab indexed under another context repo is `no-tab`: Live lists the open context repo only and
 * never switches to another.
 */
import { areaShowing, useSlotAreas, workspaceScopeOf } from "@/features/shell/slots/slot-areas";
import { BOTTOM_AREA, isBottomSlot, isMainSlot } from "@/features/viewer/lib/terminal-column";
import { agentKeyOfHandle } from "@/features/viewer/lib/session-of-agent-key";
import { isHeadlessSession } from "@/features/viewer/lib/agent-row-presentation";
import {
  findTabLocationBySessionId,
  selectHiddenTerminalTabIndex,
  selectMinimizedTerminalTabIndex,
  selectTerminalTabIndex,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { tileOwnerElsewhere } from "@/shared/windows/tile-body-owner";
import type { AgentSessionRow } from "@/tauri/commands";

export interface PlaceInput {
  /** The open context repo. */
  teamKey: string;
  headless: boolean;
  /** The name of the machine while it is offline. */
  offlineMachine: string | null;
  tab: {
    teamKey: string;
    workspaceId: string;
    tabId: string;
    sessionId: string;
    state: "running" | "minimized" | "hidden";
  } | null;
  /** The tab's workspace is open (it has a tile tree to show it). */
  workspaceOpen: boolean;
  /** The slot area a workspace is bound to; null when the primary area (main) draws it. */
  area: string | null;
  /** The label of the window holding the tab's body, when it is not this one. */
  ownerElsewhere: string | null;
  /** The area's place is hidden (the bottom slot after ⌘\). */
  areaHidden: boolean;
  /** Main's content area is a workspace slot, so a workspace has a place besides the bottom slot. */
  mainSlot: boolean;
  /** The tile key that holds the tab's body (its agent's key, else its id). */
  tileKey: string;
}

export type SessionPlace =
  | {
      kind: "tab";
      teamKey: string;
      workspaceId: string;
      tabId: string;
      tileKey: string;
      area: string | null;
      sessionId: string;
      /** Its workspace is drawn in the bottom slot while main holds workspaces too: a click opens
       *  it in its own workspace, never in that slot (D67). */
      inBottom: boolean;
      /** Its area is hidden, so a click shows it (through ⌘\) before focusing the tab: the bottom
       *  slot when it is the only workspace slot. */
      showArea: boolean;
      minimized: boolean;
    }
  | { kind: "window"; window: string; tileKey: string }
  | { kind: "no-tab" }
  | { kind: "headless" }
  | { kind: "offline"; machine: string };

export function selectSessionPlace(input: PlaceInput): SessionPlace {
  const { tab } = input;
  const shown =
    tab !== null &&
    tab.state !== "hidden" &&
    tab.teamKey === input.teamKey &&
    (input.workspaceOpen || tab.state === "minimized");
  if (!shown) {
    if (input.headless) return { kind: "headless" };
    if (input.offlineMachine) return { kind: "offline", machine: input.offlineMachine };
    return { kind: "no-tab" };
  }
  if (input.ownerElsewhere) {
    return { kind: "window", window: input.ownerElsewhere, tileKey: input.tileKey };
  }
  return {
    kind: "tab",
    teamKey: tab.teamKey,
    workspaceId: tab.workspaceId,
    tabId: tab.tabId,
    tileKey: input.tileKey,
    area: input.area,
    sessionId: tab.sessionId,
    inBottom: input.mainSlot && input.area === BOTTOM_AREA,
    showArea: !input.mainSlot && input.area !== null && input.areaHidden,
    minimized: tab.state === "minimized",
  };
}

/** The input for `row`, read from the stores now. */
export function readPlaceInput(
  row: AgentSessionRow,
  teamKey: string,
  offlineMachine: string | null,
): PlaceInput {
  const st = useViewerStore.getState();
  const sid = row.sessionId;
  const find = (index: Parameters<typeof findTabLocationBySessionId>[0]) =>
    sid ? findTabLocationBySessionId(index, sid) : null;
  const running = find(selectTerminalTabIndex(st));
  const minimized = running ? null : find(selectMinimizedTerminalTabIndex(st));
  const hidden = running || minimized ? null : find(selectHiddenTerminalTabIndex(st));
  const found = running ?? minimized ?? hidden;
  const state = running ? "running" : minimized ? "minimized" : "hidden";
  const key = found ? workspaceScopeOf(found.teamKey, found.workspaceId) : null;
  const area = key ? areaShowing(useSlotAreas.getState(), key) : null;
  const tileKey = agentKeyOfHandle(row.handle) ?? found?.tab.id ?? sid ?? row.handle;
  return {
    teamKey,
    headless: isHeadlessSession(row),
    offlineMachine,
    tab:
      found && sid
        ? {
            teamKey: found.teamKey,
            workspaceId: found.workspaceId,
            tabId: found.tab.id,
            sessionId: sid,
            state,
          }
        : null,
    workspaceOpen: found
      ? (st.workspaces[found.teamKey]?.some((w) => w.id === found.workspaceId) ?? false)
      : false,
    area,
    ownerElsewhere: found ? tileOwnerElsewhere(found.tab.id) : null,
    areaHidden: area === BOTTOM_AREA && isBottomSlot(st) && st.layoutMode === "viewer",
    mainSlot: isMainSlot(st),
    tileKey,
  };
}
