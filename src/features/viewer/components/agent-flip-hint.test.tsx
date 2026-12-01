// SPDX-License-Identifier: MIT
/**
 * The agent tile's first-run tip says the CLI is one ⌘I away until it is dismissed, and once
 * dismissed it does not come back, in this tile or another. Following it, a flip to the CLI by the
 * switch or ⌘I, marks it seen the same way.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { showAgentChat, useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import {
  chooseAgentTileView,
  flipAgentTile,
  resetAgentTileViewsForTests,
} from "../stores/agent-tile-view";
import { AgentFlipHint } from "./agent-flip-hint";

vi.mock("@/shared/stores/shortcuts-store", () => ({ useEffectiveShortcut: () => "Mod+I" }));
vi.mock("@/shared/lib/shortcuts/keystroke", () => ({ formatKeystrokeDisplay: () => "⌘I" }));

const KEY = "agent:acme:core/dev";
const SID = "sid-dev";
const tip = () => screen.queryByTestId("agent-flip-hint");

describe("the agent tile's first-run tip", () => {
  beforeEach(() => {
    useViewerStore.setState({ agentFlipHintSeen: false });
    useAgentStateStore.setState({
      bySession: {},
      activityBySession: {},
      exitBySession: {},
      processAgentBySession: { [SID]: "claude" },
    });
    useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
    resetAgentTileViewsForTests();
  });

  it("names the shortcut until dismissed, and stays dismissed", () => {
    const persist = vi
      .spyOn(useViewerStore.getState(), "persistState")
      .mockImplementation(() => {});
    const first = render(<AgentFlipHint />);
    expect(tip()).toHaveTextContent("The CLI is one click away · ⌘I");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss tip" }));
    expect(tip()).toBeNull();
    expect(useViewerStore.getState().agentFlipHintSeen).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    first.unmount();
    render(<AgentFlipHint />);
    expect(tip()).toBeNull();
  });

  it.each([
    ["the switch", () => chooseAgentTileView(KEY, SID, "cli", "focus")],
    ["⌘I", () => flipAgentTile(KEY, SID)],
  ])("is seen once the tile flips to its CLI by %s", (_how, flip) => {
    vi.spyOn(useViewerStore.getState(), "persistState").mockImplementation(() => {});
    act(() => showAgentChat(SID, "keep"));
    render(<AgentFlipHint />);
    expect(tip()).not.toBeNull();
    act(flip);
    expect(tip()).toBeNull();
    expect(useViewerStore.getState().agentFlipHintSeen).toBe(true);
  });

  it("is not seen by a flip to the chat", () => {
    render(<AgentFlipHint />);
    act(() => chooseAgentTileView(KEY, SID, "chat", "keep"));
    expect(tip()).not.toBeNull();
  });
});
