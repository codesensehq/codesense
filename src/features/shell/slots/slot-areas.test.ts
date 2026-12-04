// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/stores/layout-store-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  readLayout: vi.fn(async () => null),
}));

import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  areaLandmark,
  areaOfWorkspace,
  areaScope,
  registerSlotArea,
  sendWorkspaceToArea,
  slotAreas,
  useSlotAreas,
} from "./slot-areas";

const TEAM = "acme:default";

afterEach(() => {
  useSlotAreas.setState({ areas: [], bindings: {} });
  useViewerStore.setState({
    workspaces: {},
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
});

describe("slot areas", () => {
  it("holds an area while registered, and drops it on unregister", () => {
    const unregister = registerSlotArea({ id: "one", primary: true });
    expect(slotAreas()).toEqual([{ id: "one", primary: true, landmark: "tiles" }]);
    unregister();
    expect(slotAreas()).toEqual([]);
  });

  it("keeps only the declared fields", () => {
    const extra = { id: "one", primary: false, landmark: "tiles", label: "One" } as const;
    registerSlotArea(extra);
    expect(Object.keys(slotAreas()[0]!).sort()).toEqual(["id", "landmark", "primary"]);
    // The stop is derived, never taken: a passed one is ignored.
    expect(slotAreas()[0]!.landmark).toBe("area:one");
  });

  it("derives each area's stop: the primary's tiles, any other its own", () => {
    registerSlotArea({ id: "one", primary: true });
    registerSlotArea({ id: "two", primary: false });
    expect(slotAreas().map((a) => a.landmark)).toEqual(["tiles", "area:two"]);
    expect(areaLandmark("three", false)).toBe("area:three");
  });

  it("throws on a duplicate id or a second primary area", () => {
    registerSlotArea({ id: "one", primary: true });
    expect(() => registerSlotArea({ id: "one", primary: false })).toThrow(/already registered/);
    expect(() => registerSlotArea({ id: "two", primary: true })).toThrow(/primary/);
    expect(slotAreas().map((a) => a.id)).toEqual(["one"]);
  });

  it("lets a primary register again once the first unregisters", () => {
    registerSlotArea({ id: "one", primary: true })();
    expect(() => registerSlotArea({ id: "two", primary: true })).not.toThrow();
  });

  it("gives the primary area the team, a bound area its workspace, and any other none", () => {
    registerSlotArea({ id: "one", primary: true });
    registerSlotArea({ id: "two", primary: false });
    registerSlotArea({ id: "three", primary: false });
    useSlotAreas.setState({ bindings: { two: "ws-key" } });
    const state = useSlotAreas.getState();
    expect(areaScope(state, "one", TEAM)).toBe(TEAM);
    expect(areaScope(state, "two", TEAM)).toBe("ws-key");
    expect(areaScope(state, "three", TEAM)).toBeNull();
    expect(areaScope(state, "unregistered", TEAM)).toBeNull();
  });

  it("an unregister called twice leaves a re-registered area alone", () => {
    const unregister = registerSlotArea({ id: "one", primary: true });
    unregister();
    registerSlotArea({ id: "one", primary: true });
    unregister();
    expect(slotAreas().map((a) => a.id)).toEqual(["one"]);
  });

  it("a send to the primary area, whatever its id, gives the workspace back to the foreground", () => {
    const ws = (id: string) => ({
      id,
      kind: "generic" as const,
      cwd: `/${id}`,
      status: "ready" as const,
    });
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      activeWorkspace: { [TEAM]: "w1" },
      workspaceTileLayout: {},
      boundWorkspaceKeys: [],
    } as never);
    // No id is special: the area that draws the foreground is the one marked primary.
    registerSlotArea({ id: "anywhere", primary: true });
    registerSlotArea({ id: "main", primary: false });
    const key = workspaceKey(TEAM, ws("w2"));
    expect(sendWorkspaceToArea(key, "main")).toBe(true);
    expect(areaOfWorkspace(TEAM, "w2")).toBe("main");
    expect(sendWorkspaceToArea(key, "anywhere")).toBe(true);
    expect(areaOfWorkspace(TEAM, "w2")).toBeNull();
    expect(useSlotAreas.getState().bindings).toEqual({});
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("w2");
  });
});
