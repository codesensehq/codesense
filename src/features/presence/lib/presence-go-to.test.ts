// SPDX-License-Identifier: MIT
/**
 * A roster click: with presence on, to the tile the agent acts in and a landing request for its
 * presence; with it off, to where its session is open (its chat or CLI), as a Live row goes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("@/features/viewer/lib/focus-cascade", () => ({
  activateAndFocusTrayWorkspace: (team: string, ws: string) => calls.list.push(`ws:${team}/${ws}`),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  focusTileCell: (scope: string, cell: string) => calls.list.push(`tile:${scope}/${cell}`),
}));
vi.mock("@/features/agents-live/lib/go-to-session", () => ({
  goToSession: (place: { kind: string }) => {
    calls.list.push(`session:${place.kind}`);
    return place.kind === "tab" ? "went" : "needs-view";
  },
}));

import type { PresenceItem } from "./presence-item";
import { goToPlanOf, goToRosterEntry, usePresenceLanding } from "./presence-go-to";
import type { PresenceLocation } from "./presence-location";
import type { RosterEntry } from "./presence-roster";

const ACTED: PresenceLocation = {
  teamKey: "t",
  workspaceId: "ws-1",
  tileKey: "app:mail",
  scopeId: "t",
  cell: "ws-1",
  source: "action",
};
const entry = (presenceOn: boolean, location: PresenceLocation = ACTED): RosterEntry => ({
  role: { key: "team/ada", parentKey: null },
  currentSession: "tab-1",
  sessions: ["tab-1"],
  freshContext: false,
  item: { session: "tab-1" } as PresenceItem,
  location,
  workGroup: null,
  presenceOn,
  waiting: false,
  lead: "tab-1",
});
const TAB_PLACE = {
  kind: "tab",
  teamKey: "t",
  workspaceId: "ws-chat",
  tabId: "tab-1",
  tileKey: "agent:t/ada",
  area: null,
  sessionId: "s-1",
  inBottom: false,
  showArea: false,
  minimized: false,
} as const;

beforeEach(() => {
  calls.list = [];
  usePresenceLanding.setState({ session: null, at: 0 });
});

describe("a roster click", () => {
  it("with presence on, switches to the agent's workspace, focuses its tile and asks to land on it", () => {
    expect(goToPlanOf(entry(true)).kind).toBe("presence");
    expect(goToRosterEntry(entry(true), () => TAB_PLACE)).toBe("went");
    expect(calls.list).toEqual(["ws:t/ws-1", "tile:t/ws-1"]);
    expect(usePresenceLanding.getState().session).toBe("tab-1");
  });

  it("with presence off, goes to where its session is open, its chat or CLI, even after it acted", () => {
    expect(goToPlanOf(entry(false)).kind).toBe("session");
    expect(goToRosterEntry(entry(false), () => TAB_PLACE)).toBe("went");
    expect(calls.list).toEqual(["session:tab"]);
    expect(usePresenceLanding.getState().session).toBeNull();
  });

  it("with presence off and no tab holding it, opens the tile it last acted in", () => {
    expect(goToRosterEntry(entry(false), () => ({ kind: "no-tab" }))).toBe("went");
    expect(calls.list).toEqual(["session:no-tab", "ws:t/ws-1", "tile:t/ws-1"]);
  });

  it("does nothing for an agent with no known place", () => {
    const nowhere: PresenceLocation = {
      teamKey: null,
      workspaceId: null,
      tileKey: null,
      scopeId: null,
      cell: null,
      source: "none",
    };
    expect(goToRosterEntry(entry(true, nowhere), () => TAB_PLACE)).toBe("none");
    expect(calls.list).toEqual([]);
  });
});
