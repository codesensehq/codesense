// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dock = vi.hoisted(() => ({ open: vi.fn(), bottomSlot: false, columnShown: false }));

vi.mock("@/features/viewer/lib/open-agents-dock", () => ({ openAgentsDock: dock.open }));
vi.mock("@/features/viewer/hooks/use-team-agents", () => ({
  useTeamAgentCounts: () => ({ agents: 3, needsYou: 1 }),
}));
vi.mock("@/features/viewer/lib/terminal-column", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/terminal-column")>()),
  isBottomSlot: () => dock.bottomSlot,
  isTerminalColumnShown: () => dock.columnShown,
}));

import { useViewerStore } from "@/shared/stores/viewer-store";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { ShowInDockButton } from "./show-in-dock-button";

const TEAM = "acme:delivery";

describe("Show in dock (the nav's way to the classic Agents dock)", () => {
  beforeEach(() => {
    dock.open.mockClear();
    dock.bottomSlot = false;
    dock.columnShown = false;
    useViewerStore.setState({ workspacePanelCollapsed: false });
  });
  afterEach(() => useViewerStore.setState({ workspacePanelCollapsed: false }));

  it("shows while the dock's list is off screen, with the counts, and opens the dock", () => {
    render(<ShowInDockButton teamKey={TEAM} />);
    const button = screen.getByRole("button", { name: "Show in dock, 3 running, 1 needs you" });
    fireEvent.click(button);
    expect(dock.open).toHaveBeenCalledWith(TEAM);
  });

  it("shows while the list is folded in a shown column", () => {
    dock.columnShown = true;
    useViewerStore.setState({ workspacePanelCollapsed: true });
    render(<ShowInDockButton teamKey={TEAM} />);
    expect(screen.getByTestId("nav-show-in-dock")).toBeInTheDocument();
  });

  it("draws nothing while the list is on screen", () => {
    dock.columnShown = true;
    render(<ShowInDockButton teamKey={TEAM} />);
    expect(screen.queryByTestId("nav-show-in-dock")).toBeNull();
  });

  it("draws nothing with the bottom slot on: there is no dock", () => {
    dock.bottomSlot = true;
    render(<ShowInDockButton teamKey={TEAM} />);
    expect(screen.queryByTestId("nav-show-in-dock")).toBeNull();
  });
});

describe("View → Show Agents Dock", () => {
  const action = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.show-agents-dock")!;

  it("is a View menu item with no default key", () => {
    expect(action().menuPath).toEqual(["View", "Show Agents Dock"]);
    expect(action().defaultKeystroke).toBe("");
  });

  it("is gone with the bottom slot on, and there with it off", () => {
    dock.bottomSlot = true;
    expect(action().hidden?.()).toBe(true);
    dock.bottomSlot = false;
    expect(action().hidden?.()).toBe(false);
  });
});
