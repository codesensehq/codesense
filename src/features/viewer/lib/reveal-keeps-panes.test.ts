// SPDX-License-Identifier: MIT
/**
 * The reveal rule with main a workspace slot and the bottom pane hidden: a workspace main draws is
 * in sight; one the bottom pane draws moves to main for a reveal the person asked for, and stays
 * put, offered in a toast, for one nobody clicked. Faked: the slot areas and toasts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  area: null as string | null,
  showInPrimaryArea: vi.fn(() => true),
  toggle: vi.fn(),
  setLayoutMode: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));
vi.mock("@/features/shell/slots/slot-areas", () => ({ areaOfWorkspace: () => h.area }));
vi.mock("@/features/viewer/lib/named-workspaces-app", () => ({
  showInPrimaryArea: h.showInPrimaryArea,
}));
vi.mock("@/features/viewer/lib/focus-cascade", () => ({ toggleTerminalWithFocus: h.toggle }));
vi.mock("@/shared/lib/team-key", () => ({ getActiveTeamKey: () => "acme:core" }));
vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: {
    getState: () => ({
      layoutMode: "viewer",
      terminalVisible: false,
      terminalLayout: { bottomSlot: true, mainSlot: true },
      activeWorkspace: { "acme:core": "w1" },
      lastTerminalMode: "shared",
      setLayoutMode: h.setLayoutMode,
    }),
  },
}));

import { toast } from "sonner";

import { offerBottomPane, revealKeepingPanes } from "./reveal-keeps-panes";

describe("revealKeepingPanes with main a workspace slot and the bottom pane hidden", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.area = null;
  });

  it("a workspace main draws is in sight: no move, no toast", () => {
    expect(revealKeepingPanes("acme:core", "w1")).toBe(true);
    expect(h.showInPrimaryArea).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("a workspace the hidden bottom pane draws moves to main for a reveal the person asked for", () => {
    h.area = "bottom";
    expect(revealKeepingPanes("acme:core", "w1")).toBe(true);
    expect(h.showInPrimaryArea).toHaveBeenCalledWith("acme:core", "w1");
    expect(toast).not.toHaveBeenCalled();
  });

  it("a reveal nobody clicked moves no workspace: the bottom pane is offered", () => {
    h.area = "bottom";
    expect(revealKeepingPanes("acme:core", "w1", undefined, { move: false })).toBe(false);
    expect(h.showInPrimaryArea).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledOnce();
  });

  it("another team's reveal is not in sight and offers nothing", () => {
    expect(revealKeepingPanes("acme:ops", "w1")).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("offerBottomPane's Open bottom pane", () => {
  beforeEach(() => vi.clearAllMocks());
  const click = () => {
    const [, data] = vi.mocked(toast).mock.calls.at(-1)!;
    (data as unknown as { action: { onClick: () => void } }).action.onClick();
  };

  it("opens the pane through its own toggle, which focuses its terminal", () => {
    offerBottomPane("acme:core", "That terminal");
    click();
    expect(h.toggle).toHaveBeenCalledWith("acme:core");
  });

  it("for what takes focus itself, opens it in its last mode and focuses no terminal", () => {
    offerBottomPane("acme:core", "This run's output", { focusTerminal: false });
    click();
    expect(h.toggle).not.toHaveBeenCalled();
    expect(h.setLayoutMode).toHaveBeenCalledWith("shared");
  });
});
