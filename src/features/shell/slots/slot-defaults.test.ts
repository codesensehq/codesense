// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/stores/layout-store-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  readLayout: vi.fn(async () => null),
}));

const saved = vi.hoisted(() => ({
  ready: true,
  /** Saved workspace ids that have a record, opened into `TEAM` when asked. */
  records: new Set<string>(),
  opened: [] as string[],
}));
vi.mock("@/features/viewer/lib/named-workspaces-app", () => ({
  whenSavedWorkspacesReady: async () => saved.ready,
  openSavedWorkspaceAside: async (id: string) => {
    if (!saved.records.has(id)) return null;
    saved.opened.push(id);
    const { useViewerStore } = await import("@/shared/stores/viewer-store");
    useViewerStore.setState((s) => ({
      workspaces: {
        ...s.workspaces,
        [TEAM]: [
          ...(s.workspaces[TEAM] ?? []),
          { id, kind: "named", cwd: `/${id}`, status: "ready" },
        ],
      },
    }));
    return TEAM;
  },
}));

const sends = vi.hoisted(() => [] as [string, string][]);
vi.mock("./slot-areas", async (importOriginal) => {
  const real = await importOriginal<typeof import("./slot-areas")>();
  return {
    ...real,
    sendWorkspaceToArea: (key: string, area: string) => {
      sends.push([key, area]);
      return real.sendWorkspaceToArea(key, area);
    },
  };
});

import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { registerSlotArea, useSlotAreas, workspaceScopeOf } from "./slot-areas";
import { applyFirstLaunchSlotDefaults, resetSlotDefaultsForTests } from "./slot-defaults";

const TEAM = "acme:default";
const WS = "ws:plain";
const key = () => workspaceScopeOf(TEAM, WS);
const bound = (area: string) => useSlotAreas.getState().bindings[area] ?? null;

const cleanups: (() => void)[] = [];
const area = (id: string, reveal?: () => void) =>
  cleanups.push(registerSlotArea({ id, primary: false, ...(reveal ? { reveal } : {}) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  saved.ready = true;
  saved.records = new Set([WS]);
  saved.opened = [];
  sends.length = 0;
  resetSlotDefaultsForTests();
  cleanups.push(registerSlotArea({ id: "main", primary: true }));
});

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  useSlotAreas.setState({ areas: [], bindings: {}, focused: null });
  useViewerStore.setState({
    workspaces: {},
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("first-launch slot defaults", () => {
  it("places a plain workspace in any area through sendWorkspaceToArea, and shows the area", async () => {
    const reveal = vi.fn();
    area("x", reveal);
    expect(await applyFirstLaunchSlotDefaults(true, { x: WS })).toBe(true);
    expect(sends).toEqual([[key(), "x"]]);
    expect(bound("x")).toBe(key());
    expect(reveal).toHaveBeenCalledTimes(1);
    // Opened aside: never the team's active workspace.
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBeUndefined();
  });

  it("the bottom takes an entry the same way", async () => {
    area("bottom");
    expect(await applyFirstLaunchSlotDefaults(true, { bottom: WS })).toBe(true);
    expect(bound("bottom")).toBe(workspaceKey(TEAM, { id: WS, kind: "named" } as never));
  });

  it("does nothing on a later launch", async () => {
    area("x");
    expect(await applyFirstLaunchSlotDefaults(false, { x: WS })).toBe(false);
    expect(saved.opened).toEqual([]);
    expect(bound("x")).toBeNull();
  });

  it("gives up on an area that never registers, without throwing", async () => {
    const applying = applyFirstLaunchSlotDefaults(true, { x: WS });
    await vi.runAllTimersAsync();
    expect(await applying).toBe(false);
    expect(saved.opened).toEqual([]);
    expect(sends).toEqual([]);
  });

  it("waits for an area that registers a moment later", async () => {
    const applying = applyFirstLaunchSlotDefaults(true, { x: WS });
    await Promise.resolve();
    area("x");
    expect(await applying).toBe(true);
    expect(bound("x")).toBe(key());
  });

  it("leaves an area that already shows a workspace", async () => {
    area("x");
    useSlotAreas.setState({ bindings: { x: "acme:default/other" } });
    expect(await applyFirstLaunchSlotDefaults(true, { x: WS })).toBe(false);
    expect(saved.opened).toEqual([]);
    expect(bound("x")).toBe("acme:default/other");
  });

  it("does nothing when the workspace has no saved record", async () => {
    area("x");
    saved.records.clear();
    expect(await applyFirstLaunchSlotDefaults(true, { x: WS })).toBe(false);
    expect(sends).toEqual([]);
  });

  it("does nothing when the saved workspaces aren't ready (tiles off, no docs repo)", async () => {
    area("x");
    saved.ready = false;
    expect(await applyFirstLaunchSlotDefaults(true, { x: WS })).toBe(false);
    expect(saved.opened).toEqual([]);
  });

  it("runs once per app start", async () => {
    area("x");
    expect(await applyFirstLaunchSlotDefaults(true, { x: WS })).toBe(true);
    useSlotAreas.setState({ bindings: {} });
    expect(await applyFirstLaunchSlotDefaults(true, { x: WS })).toBe(false);
    expect(saved.opened).toEqual([WS]);
  });
});
