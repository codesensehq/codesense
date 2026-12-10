// SPDX-License-Identifier: MIT
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => ({
  opened: [] as Array<[string, string, unknown]>,
  workspaces: [] as Array<[string, string]>,
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  openKeyInTiles: (scope: string, key: string, options: unknown) => {
    shown.opened.push([scope, key, options]);
    return true;
  },
}));
vi.mock("@/features/viewer/lib/cli-workspace/store/viewer-access", () => ({
  getViewerState: () => ({
    activateTrayWorkspace: (team: string, ws: string) => shown.workspaces.push([team, ws]),
  }),
}));
vi.mock("@/features/viewer/lib/context-switch", () => ({
  recordContextChange: (_why: string, run: () => void) => run(),
}));
vi.mock("./presence-location", () => ({
  readTileHome: (tile: string) =>
    tile === "frame-a"
      ? {
          teamKey: "acme:ops",
          scopeId: "acme:ops",
          cell: "c1",
          tileKey: "doc:a",
          workspaceId: null,
        }
      : tile === "frame-b"
        ? {
            teamKey: "acme:ops",
            scopeId: "ws-2",
            cell: "c9",
            tileKey: "doc:b",
            workspaceId: "ws-2",
          }
        : null,
}));

import { followAgent, stopFollowing, useFollowAgent, usePresenceFollow } from "./presence-follow";
import { usePresenceStore } from "./presence-store";

/** Every event counts as the person's (jsdom cannot mint trusted ones). */
const person = () => true;
function Host({ isPerson = person }: { isPerson?: (e: Event) => boolean }) {
  useFollowAgent(isPerson);
  return null;
}

const stepIn = (tile: string, at: number) =>
  act(() =>
    usePresenceStore.getState().apply({
      kind: "view-action",
      phase: "step",
      tile,
      what: "click",
      by: { agent: "Mira", session: "tab-1" },
      rect: { x: 1, y: 1, w: 1, h: 1 },
      at,
    }),
  );

beforeEach(() => {
  shown.opened = [];
  shown.workspaces = [];
  usePresenceStore.setState({ bySession: {} });
  stopFollowing();
});
afterEach(() => stopFollowing());

describe("following an agent", () => {
  it("shows the tile it works in, and the next as it moves on, without taking focus", () => {
    render(<Host />);
    stepIn("frame-a", 1);
    expect(shown.opened).toEqual([]);
    act(() => followAgent("tab-1"));
    expect(shown.opened).toEqual([["acme:ops", "doc:a", { focus: false }]]);
    // It moves to a tile in another workspace: that workspace is shown, then its tab.
    stepIn("frame-b", 2);
    expect(shown.workspaces).toEqual([["acme:ops", "ws-2"]]);
    expect(shown.opened.at(-1)).toEqual(["ws-2", "doc:b", { focus: false }]);
    // More steps in the same tile show nothing again.
    stepIn("frame-b", 3);
    expect(shown.opened).toHaveLength(2);
  });

  it("ends on the person's Esc or click, and not on another key", () => {
    render(<Host />);
    act(() => followAgent("tab-1"));
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" })));
    expect(usePresenceFollow.getState().session).toBe("tab-1");
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(usePresenceFollow.getState().session).toBeNull();
    act(() => followAgent("tab-1"));
    act(() => void document.dispatchEvent(new Event("pointerdown")));
    expect(usePresenceFollow.getState().session).toBeNull();
  });

  it("an agent's dispatched events never end it", () => {
    render(<Host isPerson={(e) => e.isTrusted} />);
    act(() => followAgent("tab-1"));
    act(() => void document.dispatchEvent(new Event("pointerdown")));
    act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(usePresenceFollow.getState().session).toBe("tab-1");
  });

  it("does nothing while nobody is followed", () => {
    render(<Host />);
    stepIn("frame-a", 1);
    stepIn("frame-b", 2);
    expect(shown.opened).toEqual([]);
    expect(shown.workspaces).toEqual([]);
  });
});
