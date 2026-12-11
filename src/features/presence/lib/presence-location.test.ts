// SPDX-License-Identifier: MIT
/**
 * Where an agent is: the tile it last acted in, resolved to its workspace; else where its session
 * is open; else nowhere.
 */
import { describe, expect, it } from "vitest";

import type { SessionPlace } from "@/features/agents-live/lib/session-place";

import { locationOf, type TileHome } from "./presence-location";

const HOME: TileHome = {
  teamKey: "acme:default",
  scopeId: "acme:default",
  cell: "ws-launch",
  tileKey: "app:mail",
  workspaceId: "ws-launch",
};
const TAB: SessionPlace = {
  kind: "tab",
  teamKey: "acme:default",
  workspaceId: "ws-chat",
  tabId: "tab-1",
  tileKey: "agent:acme:default/ada",
  area: null,
  sessionId: "s-1",
  inBottom: false,
  showArea: false,
  minimized: false,
};
const homes = (tile: string) => (tile === "frame-7" ? HOME : null);

describe("locationOf", () => {
  it("is the workspace and tile of the agent's last action, before its session's place", () => {
    expect(locationOf({ tile: "frame-7", place: TAB, tileHome: homes })).toEqual({
      teamKey: "acme:default",
      workspaceId: "ws-launch",
      tileKey: "app:mail",
      scopeId: "acme:default",
      cell: "ws-launch",
      source: "action",
    });
  });

  it("is its session's tab when it has not acted, or its tile has closed", () => {
    for (const tile of [null, "frame-gone"]) {
      expect(locationOf({ tile, place: TAB, tileHome: homes })).toMatchObject({
        workspaceId: "ws-chat",
        tileKey: "agent:acme:default/ada",
        source: "session",
      });
    }
  });

  it("names another window's tile, and is nowhere for a headless or unopened agent", () => {
    expect(
      locationOf({
        tile: null,
        place: { kind: "window", window: "w2", tileKey: "k" },
        tileHome: homes,
      }),
    ).toMatchObject({ tileKey: "k", workspaceId: null, source: "window" });
    for (const place of [{ kind: "headless" }, { kind: "no-tab" }, null] as const) {
      expect(locationOf({ tile: null, place, tileHome: homes }).source).toBe("none");
    }
  });
});
