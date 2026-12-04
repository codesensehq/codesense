// SPDX-License-Identifier: MIT
/**
 * What a slot area's label and empty states read, through the one hook: the bound workspace (null
 * once its record is gone), whether there is a context repo, and the team's open workspaces. A
 * context-repo or team switch unbinds the area, so its workspace goes back to the foreground and the area
 * shows its label again.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/stores/layout-store-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  readLayout: vi.fn(async () => null),
}));

import { workspaceKey } from "@/shared/lib/workspace-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { registerSlotArea, sendWorkspaceToArea, useSlotAreas } from "./slot-areas";
import { useAreaState, useBoundWorkspace } from "./use-area-state";

const TEAM = "acme:alpha";
const AREA = "side";
const ws = (id: string) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
});

let unregister = () => {};
beforeEach(() => {
  useOrgStore.setState({ activeOrgSlug: "acme" });
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
  unregister = registerSlotArea({ id: AREA, primary: false });
});
afterEach(() => {
  cleanup();
  unregister();
  useSlotAreas.setState({ areas: [], bindings: {} });
  useViewerStore.setState({
    workspaces: {},
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
});

describe("useAreaState", () => {
  it("with nothing bound, no workspace; the team's open ones to pick from", () => {
    const { result } = renderHook(() => useAreaState(AREA, TEAM));
    expect(result.current.bound).toBeNull();
    expect(result.current.noRepo).toBe(false);
    expect(result.current.open.map((w) => w.id)).toEqual(["w1", "w2"]);
  });

  it("with no context repo, nothing to pick: the inert state", () => {
    const { result } = renderHook(() => useAreaState(AREA, null));
    expect(result.current).toEqual({ bound: null, noRepo: true, open: [] });
  });

  it("reads the workspace bound to the area, and none once its record is gone", () => {
    const { result } = renderHook(() => useAreaState(AREA, TEAM));
    act(() => void sendWorkspaceToArea(workspaceKey(TEAM, ws("w2")), AREA));
    expect(result.current.bound?.id).toBe("w2");
    act(() => useViewerStore.setState({ workspaces: { [TEAM]: [ws("w1")] } } as never));
    expect(result.current.bound).toBeNull();
  });

  it("a context-repo switch unbinds the area, so it shows its label again", () => {
    const { result } = renderHook(() => useAreaState(AREA, TEAM));
    const label = renderHook(() => useBoundWorkspace(AREA, TEAM));
    act(() => void sendWorkspaceToArea(workspaceKey(TEAM, ws("w2")), AREA));
    expect(label.result.current?.id).toBe("w2");
    act(() => useOrgStore.setState({ activeOrgSlug: "other" }));
    expect(useSlotAreas.getState().bindings[AREA]).toBeUndefined();
    expect(result.current.bound).toBeNull();
    expect(label.result.current).toBeNull();
  });

  it("a team switch in the same context repo unbinds the area: no other team's tiles draw there", () => {
    const { result, rerender } = renderHook(({ team }) => useAreaState(AREA, team), {
      initialProps: { team: TEAM },
    });
    act(() => void sendWorkspaceToArea(workspaceKey(TEAM, ws("w2")), AREA));
    expect(result.current.bound?.id).toBe("w2");
    rerender({ team: "acme:beta" });
    expect(useSlotAreas.getState().bindings[AREA]).toBeUndefined();
    expect(result.current.bound).toBeNull();
  });

  it("a label beside the place reads the binding but never unbinds on a switch", () => {
    const label = renderHook(() => useBoundWorkspace(AREA, TEAM));
    act(() => void sendWorkspaceToArea(workspaceKey(TEAM, ws("w2")), AREA));
    act(() => useOrgStore.setState({ activeOrgSlug: "other" }));
    expect(useSlotAreas.getState().bindings[AREA]).toBe(workspaceKey(TEAM, ws("w2")));
    expect(label.result.current?.id).toBe("w2");
  });
});
