// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useAgentStateStore } from "@/shared/stores/agent-state-store";

import { showAgentChat, useAgentInboxRailStore } from "./agent-inbox-rail-store";
import {
  applyStoredAgentTileView,
  carryAgentTileView,
  chooseAgentTileView,
  flipAgentTile,
  resetAgentTileViewsForTests,
  setAgentTileViewOverride,
  storedAgentTileView,
  STORED_VIEWS_KEPT,
  storeAgentTileView,
  useAgentTileView,
} from "./agent-tile-view";

const SID = "sid-triage";
const KEY = "agent:acme:core/triage";

const shown = () => useAgentInboxRailStore.getState().bySession[SID]?.shown === true;

beforeEach(() => {
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { [SID]: "claude" },
  });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  resetAgentTileViewsForTests();
});

describe("an agent tile's view", () => {
  it("is its session's chat state while no override is set", () => {
    const { result } = renderHook(() => useAgentTileView(KEY, SID));
    expect(result.current).toBe("cli");
    act(() => showAgentChat(SID, "keep"));
    expect(result.current).toBe("chat");
  });

  it("shows the override while it is set, leaves the stored view unwritten, and clearing it restores the view", () => {
    act(() => chooseAgentTileView(KEY, SID, "chat", "keep"));
    const { result } = renderHook(() => useAgentTileView(KEY, SID));
    expect(result.current).toBe("chat");

    act(() => setAgentTileViewOverride(KEY, "cli"));
    expect(result.current).toBe("cli");
    // Neither the tile's stored view nor its session's chat state is written by the override.
    expect(storedAgentTileView(KEY)).toBe("chat");
    expect(shown()).toBe(true);

    act(() => setAgentTileViewOverride(KEY, null));
    expect(result.current).toBe("chat");
  });

  it("an override on one tile changes no other tile's view", () => {
    const other = renderHook(() => useAgentTileView("agent:acme:core/other", SID));
    act(() => setAgentTileViewOverride(KEY, "chat"));
    expect(other.result.current).toBe("cli");
  });

  it("the person's choice is stored by tile key", () => {
    act(() => chooseAgentTileView(KEY, SID, "chat", "keep"));
    expect(storedAgentTileView(KEY)).toBe("chat");
    expect(shown()).toBe(true);
    act(() => flipAgentTile(KEY, SID));
    expect(storedAgentTileView(KEY)).toBe("cli");
    expect(shown()).toBe(false);
  });

  it("under an override a choice and ⌘I write nothing, and clearing it restores the view kept before", () => {
    act(() => chooseAgentTileView(KEY, SID, "chat", "keep"));
    act(() => setAgentTileViewOverride(KEY, "cli"));
    act(() => chooseAgentTileView(KEY, SID, "cli", "keep"));
    act(() => flipAgentTile(KEY, SID));
    expect(storedAgentTileView(KEY)).toBe("chat");
    expect(shown()).toBe(true);
    act(() => setAgentTileViewOverride(KEY, null));
    const { result } = renderHook(() => useAgentTileView(KEY, SID));
    expect(result.current).toBe("chat");
  });

  it("a remounted tile opens on its stored view, not on the CLI (tiles replace the reattach rule)", () => {
    storeAgentTileView(KEY, "chat");
    // A reattached session has no chat state: a strip tab would open on its CLI.
    expect(shown()).toBe(false);
    act(() => applyStoredAgentTileView(KEY, SID));
    expect(shown()).toBe(true);
  });

  it("a tile with no stored view leaves its session's chat state alone", () => {
    act(() => applyStoredAgentTileView(KEY, SID));
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBeUndefined();
  });

  it("keeps the newest stored views only", () => {
    for (let n = 0; n <= STORED_VIEWS_KEPT; n++) storeAgentTileView(`agent:acme:core/a${n}`, "cli");
    expect(storedAgentTileView("agent:acme:core/a0")).toBeNull();
    expect(storedAgentTileView(`agent:acme:core/a${STORED_VIEWS_KEPT}`)).toBe("cli");
  });
});

describe("a tile that follows its role to a successor session", () => {
  it("keeps its Chat view, and its CLI view", () => {
    useAgentStateStore.setState({
      processAgentBySession: { "s-a": "claude", "s-b": "claude", "s-c": "claude" },
    });
    act(() => showAgentChat("s-a", "keep"));
    act(() => carryAgentTileView("s-a", "s-b"));
    expect(useAgentInboxRailStore.getState().bySession["s-b"]?.shown).toBe(true);
    act(() => carryAgentTileView("s-b", "s-c"));
    act(() => carryAgentTileView("s-d", "s-b"));
    expect(useAgentInboxRailStore.getState().bySession["s-b"]?.shown).toBe(false);
  });
});
