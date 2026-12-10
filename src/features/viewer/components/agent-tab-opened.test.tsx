// SPDX-License-Identifier: MIT
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearAgentOpen,
  resetAgentOpensForTests,
  useAgentOpensStore,
} from "@/features/groups/agent-opens-store";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

vi.mock("@/features/dashboard/lib/live-hub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/dashboard/lib/live-hub")>()),
  liveHub: { watch: () => () => {} },
}));

import { useAgentOpenTabMark } from "./agent-tab-opened";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/features/viewer/lib/cli-workspace/transport/terminal-launch-source";
import { TileTabFrame, TileTabsContext, type TileTabsView } from "./tile-tab-frame";
import { tabFaceOfKey } from "./tile-tab-faces";

const BOARD = "dashboard:team:acme:core/board";
const NOTES = "dashboard:team:acme:core/notes";
const OTHER = "dashboard:team:acme:core/other";
const cells: CellTabsMap = new Map([
  ["c1", { keys: [BOARD, NOTES], active: BOARD }],
  ["c2", { keys: [OTHER], active: OTHER }],
]);
const view: TileTabsView = {
  cells,
  describe: (key) => tabFaceOfKey(key),
  onSelect: vi.fn(),
  onClose: vi.fn(),
};
const open = (key: string, landing: "besideAgent" | "backgroundTab" = "besideAgent") =>
  act(() => useAgentOpensStore.getState().mark(key, { agent: "dev", landing }));

beforeEach(() => {
  resetAgentOpensForTests();
});

describe("an agent-added tab's mark", () => {
  it("marks the face of a tab an agent added until it is cleared, and only that face", () => {
    const { result } = renderHook(() => useAgentOpenTabMark(cells.get("c1")!.keys));
    const face = tabFaceOfKey(NOTES);
    expect(result.current(face)).toBe(face);
    open(NOTES, "backgroundTab");
    expect(result.current(face)).toMatchObject({ addedBy: { agent: "dev", background: true } });
    expect(result.current(tabFaceOfKey(BOARD)).addedBy).toBeUndefined();
    act(() => clearAgentOpen(NOTES));
    expect(result.current(face)).toBe(face);
  });

  it("names the agent on the tab, pulses it, and dots a background open only", () => {
    render(
      <TileTabsContext.Provider value={view}>
        <TileTabFrame tileKey={BOARD}>
          <div />
        </TileTabFrame>
      </TileTabsContext.Provider>,
    );
    open(NOTES, "backgroundTab");
    const tab = screen.getByRole("tab", { name: /notes.*added by dev/ });
    expect(tab.hasAttribute("data-tile-tab-added")).toBe(true);
    expect(tab.querySelector("[data-tile-tab-added-dot]")).not.toBeNull();
    open(BOARD, "besideAgent");
    const beside = screen.getByRole("tab", { name: /board.*added by dev/ });
    expect(beside.hasAttribute("data-tile-tab-added")).toBe(true);
    expect(beside.querySelector("[data-tile-tab-added-dot]")).toBeNull();
  });

  it("carries the adding agent's face, from the roster, in place of the dot", () => {
    useAgentListProjectionStore.setState({
      sessions: [
        {
          handle: "acme/dev",
          sessionId: "tab-dev",
          displayName: "Dev",
          avatar: null,
          agentRevision: null,
          rowNames: undefined,
        } as unknown as AgentSessionRow,
      ],
    });
    render(
      <TileTabsContext.Provider value={view}>
        <TileTabFrame tileKey={BOARD}>
          <div />
        </TileTabFrame>
      </TileTabsContext.Provider>,
    );
    open(NOTES, "backgroundTab");
    const tab = screen.getByRole("tab", { name: /notes.*added by dev/ });
    expect(tab.querySelector("[data-tile-tab-added-face]")).not.toBeNull();
    expect(tab.querySelector("[data-tile-tab-added-dot]")).toBeNull();
    // Added behind: the shown tab is still the board.
    expect(screen.getByRole("tab", { name: /board/ }).getAttribute("aria-selected")).toBe("true");
    useAgentListProjectionStore.setState({ sessions: null });
  });

  it("a touch on the tile clears its mark, and a tab pick clears that tab's", () => {
    render(
      <TileTabsContext.Provider value={view}>
        <TileTabFrame tileKey={BOARD}>
          <button type="button">Body</button>
        </TileTabFrame>
      </TileTabsContext.Provider>,
    );
    open(BOARD);
    open(NOTES, "backgroundTab");
    fireEvent.pointerDown(screen.getByRole("button", { name: "Body" }));
    expect(useAgentOpensStore.getState().opens[BOARD]).toBeUndefined();
    expect(useAgentOpensStore.getState().opens[NOTES]).toBeDefined();
    fireEvent.click(screen.getByRole("tab", { name: /notes/ }));
    expect(useAgentOpensStore.getState().opens[NOTES]).toBeUndefined();
    expect(screen.queryByRole("tab", { name: /added by/ })).toBeNull();
  });

  it("per bar: an open commits only the frame whose bar holds the tab", () => {
    const commits = { c1: 0, c2: 0 };
    render(
      <TileTabsContext.Provider value={view}>
        <Profiler id="tile:c1" onRender={() => (commits.c1 += 1)}>
          <TileTabFrame tileKey={BOARD}>
            <div />
          </TileTabFrame>
        </Profiler>
        <Profiler id="tile:c2" onRender={() => (commits.c2 += 1)}>
          <TileTabFrame tileKey={OTHER}>
            <div />
          </TileTabFrame>
        </Profiler>
      </TileTabsContext.Provider>,
    );
    commits.c1 = commits.c2 = 0;
    open(OTHER);
    expect(commits).toEqual({ c1: 0, c2: 1 });
    const frame = screen.getAllByRole("tablist")[1].closest("[data-tile-frame]") as HTMLElement;
    expect(within(frame).getByRole("tab", { name: /added by dev/ })).toBeTruthy();
  });

  it("moves no focus", () => {
    render(
      <TileTabsContext.Provider value={view}>
        <button type="button">Terminal</button>
        <TileTabFrame tileKey={BOARD}>
          <div />
        </TileTabFrame>
      </TileTabsContext.Provider>,
    );
    const held = screen.getByRole("button", { name: "Terminal" });
    held.focus();
    open(NOTES, "backgroundTab");
    expect(document.activeElement).toBe(held);
  });
});
