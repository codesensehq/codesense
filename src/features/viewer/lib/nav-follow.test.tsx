// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useNavFollowedFile } from "@/shared/stores/nav-followed-file";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";

vi.mock("./tile-key-actions", async (original) => ({
  ...(await original<typeof import("./tile-key-actions")>()),
  tileKeysOn: () => true,
}));

import { selectNavClick, useNavFollow, withoutNavFollow } from "./nav-follow";

const TEAM = "acme:core";
const PLAN = "doc:acme:core/plan.md";
const GUIDE = "doc:acme:core/guide.md";
const SHELL = "term-1";
const reveal = vi.fn((..._args: unknown[]) => true);

const setTabs = (cell: string, keys: string[], active: string) =>
  act(() =>
    useTileCellTabs.getState().update(TEAM, (cells) => new Map(cells).set(cell, { keys, active })),
  );

beforeEach(() => {
  reveal.mockClear();
  useOrgStore.setState({ orgs: [{ slug: "acme", org_root: "/orgs/acme" }] as never });
  useViewerStore.setState({ revealInNav: reveal as never });
  useTileFocus.setState({ byTeam: {} });
  useTileCellTabs.setState({ byTeam: {} });
  useNavFollowedFile.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, (cells) =>
      new Map(cells)
        .set("a", { keys: ["a", PLAN], active: PLAN })
        .set("b", { keys: ["b", GUIDE, SHELL], active: GUIDE }),
    );
});

describe("the nav follows the person's focus", () => {
  it("reveals the file of a tile the person focuses, and selects its row", () => {
    renderHook(() => useNavFollow(TEAM, true));
    expect(reveal).not.toHaveBeenCalled();
    act(() => useTileFocus.getState().focusTile(TEAM, "a"));
    expect(reveal).toHaveBeenLastCalledWith(TEAM, "/orgs/acme/core/content/plan.md");
    expect(useNavFollowedFile.getState().byTeam[TEAM]).toBe("/orgs/acme/core/content/plan.md");
    act(() => useTileFocus.getState().focusTile(TEAM, "b"));
    expect(reveal).toHaveBeenLastCalledWith(TEAM, "/orgs/acme/core/content/guide.md");
  });

  it("reveals the file a tab shows in the focused tile, not one shown in another tile", () => {
    renderHook(() => useNavFollow(TEAM, true));
    act(() => useTileFocus.getState().focusTile(TEAM, "b"));
    reveal.mockClear();
    setTabs("a", ["a", PLAN, GUIDE], GUIDE);
    expect(reveal).not.toHaveBeenCalled();
    setTabs("b", ["b", GUIDE, PLAN, SHELL], PLAN);
    expect(reveal).toHaveBeenCalledWith(TEAM, "/orgs/acme/core/content/plan.md");
  });

  it("reveals the file area's shown file when it changes", () => {
    renderHook(() => useNavFollow(TEAM, true));
    act(() =>
      useViewerStore.setState((s) => ({ fileArea: { ...s.fileArea, tabs: [PLAN], active: PLAN } })),
    );
    expect(reveal).toHaveBeenCalledWith(TEAM, "/orgs/acme/core/content/plan.md");
  });

  it("leaves a tab with no file alone", () => {
    renderHook(() => useNavFollow(TEAM, true));
    act(() => useTileFocus.getState().focusTile(TEAM, "b"));
    reveal.mockClear();
    setTabs("b", ["b", GUIDE, SHELL], SHELL);
    expect(reveal).not.toHaveBeenCalled();
  });

  it("leaves the nav alone for what an agent's open adds without focus", () => {
    renderHook(() => useNavFollow(TEAM, true));
    act(() => useTileFocus.getState().focusTile(TEAM, "b"));
    reveal.mockClear();
    withoutNavFollow(() => setTabs("b", ["b", GUIDE, PLAN, SHELL], PLAN));
    expect(reveal).not.toHaveBeenCalled();
    // The next change of the person's follows again.
    setTabs("b", ["b", GUIDE, PLAN, SHELL], GUIDE);
    expect(reveal).toHaveBeenCalledWith(TEAM, "/orgs/acme/core/content/guide.md");
  });

  it("selects a clicked row without revealing it, even when the open's focus lands after", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    renderHook(() => useNavFollow(TEAM, true));
    const path = "/orgs/acme/core/content/plan.md";
    selectNavClick(TEAM, path, () => undefined);
    expect(useNavFollowedFile.getState().byTeam[TEAM]).toBe(path);
    act(() => useTileFocus.getState().focusTile(TEAM, "a"));
    expect(reveal).not.toHaveBeenCalled();
    // Later, focusing it again is the person's, and reveals.
    vi.spyOn(Date, "now").mockReturnValue(1_005_000);
    act(() => useTileFocus.getState().focusTile(TEAM, "b"));
    act(() => useTileFocus.getState().focusTile(TEAM, "a"));
    expect(reveal).toHaveBeenLastCalledWith(TEAM, path);
    vi.restoreAllMocks();
  });

  it("follows nothing while off, as in a team behind the one on screen", () => {
    renderHook(() => useNavFollow(TEAM, false));
    act(() => useTileFocus.getState().focusTile(TEAM, "a"));
    expect(reveal).not.toHaveBeenCalled();
  });
});
