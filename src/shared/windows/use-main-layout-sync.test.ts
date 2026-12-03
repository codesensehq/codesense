// SPDX-License-Identifier: MIT
/**
 * `main` tells the registry the Layout it shows (`use-main-layout-sync.ts`): Home or a named
 * group with `auto`, nothing for another rail, and it leaves a Layout another window shows.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({
  tiles: true,
  outcome: { focused: null } as { focused: string | null; pending?: string },
  setLayout: vi.fn(),
  setRepo: vi.fn(),
  leaveShown: vi.fn(),
}));

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => seam.tiles }));
vi.mock("@/tauri/commands", () => ({
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  windowSetRepo: seam.setRepo,
  windowSetLayout: seam.setLayout,
}));
vi.mock("@/features/viewer/lib/group-menu", () => ({ leaveShown: seam.leaveShown }));
vi.mock("./shell-layout", () => ({
  layoutRefOf: async (t: { railKey: string | null }) => `acme:fg-${t.railKey ?? "home"}`,
}));

import { customRailKey } from "@/features/viewer/lib/workspace-groups";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useMainLayoutSync } from "./use-main-layout-sync";

const TEAM = "acme:docs";
const GROUP_RAIL = customRailKey("g1");

const show = (mode: "flat" | "grouped", rail = "") =>
  act(() => {
    useViewerStore.setState({
      trayMode: { [TEAM]: mode },
      selectedEpicDirName: { [TEAM]: rail },
    });
  });

beforeEach(() => {
  vi.clearAllMocks();
  seam.tiles = true;
  seam.outcome = { focused: null };
  seam.setRepo.mockResolvedValue(null);
  seam.setLayout.mockImplementation(async () => seam.outcome);
  useOrgStore.setState({
    activeOrgSlug: "acme",
    activeTeamName: "docs",
    orgs: [{ slug: "acme", org_root: "/w/acme", teams: [{ name: "docs" }] }] as never,
  });
  useViewerStore.setState({ trayMode: { [TEAM]: "flat" }, selectedEpicDirName: {} });
});

describe("useMainLayoutSync", () => {
  it("announces Home with auto, after main's repo", async () => {
    renderHook(() => useMainLayoutSync());
    await waitFor(() => expect(seam.setLayout).toHaveBeenCalledTimes(1));
    expect(seam.setLayout).toHaveBeenCalledWith("main", "acme:fg-home", { auto: true });
    expect(seam.setRepo).toHaveBeenCalledWith("main", "acme");
    expect(seam.setRepo.mock.invocationCallOrder[0]).toBeLessThan(
      seam.setLayout.mock.invocationCallOrder[0],
    );
    expect(seam.leaveShown).not.toHaveBeenCalled();
  });

  it("announces a named group, then Home again when its switch is left", async () => {
    show("grouped", GROUP_RAIL);
    renderHook(() => useMainLayoutSync());
    await waitFor(() => expect(seam.setLayout).toHaveBeenCalledTimes(1));
    expect(seam.setLayout).toHaveBeenLastCalledWith("main", `acme:fg-${GROUP_RAIL}`, {
      auto: true,
    });
    show("flat");
    await waitFor(() => expect(seam.setLayout).toHaveBeenCalledTimes(2));
    expect(seam.setLayout).toHaveBeenLastCalledWith("main", "acme:fg-home", { auto: true });
  });

  it("announces nothing for a rail that is no file", async () => {
    show("grouped", "epic-1");
    renderHook(() => useMainLayoutSync());
    await waitFor(() => expect(seam.setLayout).toHaveBeenCalledTimes(1));
    expect(seam.setLayout).toHaveBeenCalledWith("main", null, { auto: true });
  });

  it("leaves Home for the next view when another window shows it", async () => {
    seam.outcome = { focused: "pane-1" };
    renderHook(() => useMainLayoutSync());
    await waitFor(() => expect(seam.leaveShown).toHaveBeenCalledWith(TEAM, null));
  });

  it("leaves a Layout a pending window holds", async () => {
    seam.outcome = { focused: null, pending: "pane-2" };
    show("grouped", GROUP_RAIL);
    renderHook(() => useMainLayoutSync());
    await waitFor(() => expect(seam.leaveShown).toHaveBeenCalledWith(TEAM, GROUP_RAIL));
  });

  it("asks for nothing with tiles off or no org", async () => {
    seam.tiles = false;
    const { unmount } = renderHook(() => useMainLayoutSync());
    await new Promise((r) => setTimeout(r, 0));
    expect(seam.setLayout).not.toHaveBeenCalled();
    unmount();
    seam.tiles = true;
    useOrgStore.setState({ activeOrgSlug: null });
    renderHook(() => useMainLayoutSync());
    await new Promise((r) => setTimeout(r, 0));
    expect(seam.setLayout).not.toHaveBeenCalled();
  });
});
