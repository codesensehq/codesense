// SPDX-License-Identifier: MIT
/**
 * A row click on a workspace another area shows leaves it there with its own tiles, focused; it
 * never sends it to main, which would fold its tiles into one. Any other workspace shows in main.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  area: null as string | null,
  showInPrimaryArea: vi.fn(),
  activate: vi.fn(),
  openSaved: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/features/shell/slots/slot-areas", () => ({
  areaOfWorkspace: () => calls.area,
}));
vi.mock("@/features/viewer/lib/focus-cascade", () => ({
  activateAndFocusTrayWorkspace: calls.activate,
}));
vi.mock("@/features/viewer/lib/named-workspaces-app", () => ({
  openSavedNamedWorkspace: calls.openSaved,
  showInPrimaryArea: calls.showInPrimaryArea,
}));

import { openWorkspaceRow } from "./open-workspace-row";

const TEAM = "acme/widgets:default";

describe("openWorkspaceRow", () => {
  beforeEach(() => {
    calls.area = null;
    vi.clearAllMocks();
  });

  it("keeps a workspace another area shows in that area, and activates it there", () => {
    calls.area = "right";
    openWorkspaceRow(TEAM, { id: "ws:alpha", named: true, open: true });
    expect(calls.showInPrimaryArea).not.toHaveBeenCalled();
    expect(calls.activate).toHaveBeenCalledWith(TEAM, "ws:alpha");
  });

  it("shows any other open workspace in the primary area", () => {
    openWorkspaceRow(TEAM, { id: "ws:alpha", named: true, open: true });
    expect(calls.showInPrimaryArea).toHaveBeenCalledWith(TEAM, "ws:alpha");
    expect(calls.activate).toHaveBeenCalledWith(TEAM, "ws:alpha");
  });

  it("opens a closed saved workspace", () => {
    openWorkspaceRow(TEAM, { id: "ws:alpha", named: true, open: false });
    expect(calls.openSaved).toHaveBeenCalledWith(TEAM, "ws:alpha");
    expect(calls.showInPrimaryArea).not.toHaveBeenCalled();
  });
});
