// SPDX-License-Identifier: MIT
/**
 * The agent tile's first-run tip says the CLI is one ⌘I away until it is dismissed, and once
 * dismissed it does not come back, in this tile or another.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useViewerStore } from "@/shared/stores/viewer-store";

import { AgentFlipHint } from "./agent-flip-hint";

vi.mock("@/shared/stores/shortcuts-store", () => ({ useEffectiveShortcut: () => "Mod+I" }));
vi.mock("@/shared/lib/shortcuts/keystroke", () => ({ formatKeystrokeDisplay: () => "⌘I" }));

const tip = () => screen.queryByTestId("agent-flip-hint");

describe("the agent tile's first-run tip", () => {
  beforeEach(() => {
    useViewerStore.setState({ agentFlipHintSeen: false });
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
});
