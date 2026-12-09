// SPDX-License-Identifier: MIT
/** The remembered shells a Restart reads: kept while a tile holds the tab, then forgotten. Each
 *  test uses its own session ids: the record outlives a test. */
import { beforeEach, describe, expect, it } from "vitest";

import { workspaceKey } from "@/shared/lib/workspace-key";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { rememberedShellOf, terminalTabNameOf, terminalTabNames } from "./tab-names-by-session";

const TEAM = "acme:default";
const CELL = "doc:acme:default/board.html";
const LAYOUT = workspaceKey(TEAM, { id: "w1" });

/** The layouts list these shells, each named after its session. */
function listShells(...sessions: string[]) {
  useViewerStore.setState({
    terminalLayout: {
      ...useViewerStore.getState().terminalLayout,
      byKey: {
        [LAYOUT]: { tabs: sessions.map((s) => ({ id: s, sessionId: s, name: `Shell ${s}` })) },
      },
    },
  } as never);
  // A tab bar reads the names after each layout change.
  terminalTabNames(useViewerStore.getState());
}

/** The tile holds these tabs. */
function holdTabs(...keys: string[]) {
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[CELL, { keys: [CELL, ...keys], active: CELL }]]));
}

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [{ id: "w1", kind: "generic", cwd: "/w1" }] } as never,
  });
  holdTabs();
  listShells();
});

describe("remembered shells", () => {
  it("records a shell when a layout lists it, with its workspace's folder", () => {
    listShells("s1");
    expect(rememberedShellOf("s1")).toEqual({ name: "Shell s1", cwd: "/w1", workspaceId: "w1" });
    expect(terminalTabNameOf("s1")).toBe("Shell s1");
  });

  it("keeps an ended shell while a tile holds its tab, so Restart can start it again", () => {
    holdTabs("e1");
    listShells("e1");
    listShells();
    expect(terminalTabNameOf("e1")).toBeNull();
    expect(rememberedShellOf("e1")?.name).toBe("Shell e1");
  });

  it("forgets a shell no layout lists and no tile holds", () => {
    holdTabs("f1");
    listShells("f1", "f2");
    listShells();
    expect(rememberedShellOf("f1")).toBeDefined();
    expect(rememberedShellOf("f2")).toBeUndefined();
    holdTabs();
    listShells("f3");
    expect(rememberedShellOf("f1")).toBeUndefined();
    expect(rememberedShellOf("f3")).toBeDefined();
  });

  it("stays bounded across many shells that come and go", () => {
    // Each one is read by name, as a tab bar does.
    for (let i = 0; i < 200; i++) {
      listShells(`gone-${i}`);
      expect(terminalTabNameOf(`gone-${i}`)).toBe(`Shell gone-${i}`);
    }
    listShells();
    for (let i = 0; i < 200; i++) expect(rememberedShellOf(`gone-${i}`)).toBeUndefined();
  });
});
