// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@/test-utils";

const viewer = vi.hoisted(() => ({
  retryWorkspaceCreate: vi.fn(async () => {}),
  closeWorkspace: vi.fn(),
  tabs: [] as Array<{ name: string }>,
}));
vi.mock("@/features/viewer/lib/cli-workspace/store/viewer-access", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/cli-workspace/store/viewer-access")>()),
  getViewerState: () => viewer,
  selectWorkspaceTabs: () => viewer.tabs,
}));

const { MissingFolderActions } = await import("./workspace-terminal-panels");

const ws = {
  id: "sv-1",
  kind: "story",
  cwd: "/wt/sv-1",
  storyId: "SV-1",
  status: "error",
  statusError: "Worktree no longer exists on disk",
  worktreeMissing: true,
} as const;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  viewer.tabs = [];
});

describe("a story whose worktree folder went missing", () => {
  it("Recreate makes it again in place, as a reopen does", () => {
    render(<MissingFolderActions ws={ws} teamKey="acme:core" />);
    fireEvent.click(screen.getByRole("button", { name: "Recreate" }));
    expect(viewer.retryWorkspaceCreate).toHaveBeenCalledWith("acme:core", "sv-1");
    expect(viewer.closeWorkspace).not.toHaveBeenCalled();
  });

  it("Remove names its live tabs first, then keeps them running or ends them", () => {
    viewer.tabs = [{ name: "Coordinator" }, { name: "zsh" }];
    render(<MissingFolderActions ws={ws} teamKey="acme:core" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(screen.getByText("Remove SV-1? Its live tabs: Coordinator, zsh.")).toBeTruthy();
    expect(viewer.closeWorkspace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove and end them" }));
    expect(viewer.closeWorkspace).toHaveBeenCalledWith("acme:core", "sv-1", {
      killTerminals: true,
    });
  });

  it("Remove keeping the tabs running closes the workspace and ends nothing", () => {
    viewer.tabs = [{ name: "Coordinator" }];
    render(<MissingFolderActions ws={ws} teamKey="acme:core" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove, keep tabs running" }));
    expect(viewer.closeWorkspace).toHaveBeenCalledWith("acme:core", "sv-1");
  });

  it("Cancel goes back, and a workspace with no live tabs removes with a plain Remove", () => {
    render(<MissingFolderActions ws={ws} teamKey="acme:core" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Recreate" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(screen.getByText("Remove SV-1?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(viewer.closeWorkspace).toHaveBeenCalledWith("acme:core", "sv-1");
  });
});
