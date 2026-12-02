// SPDX-License-Identifier: MIT
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { projectSessionStatus, resetSessionProjection } from "@/test/session-projection-fixture";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";
import type { SessionListRow } from "@/tauri/commands";

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("@/features/dashboard/lib/live-hub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/dashboard/lib/live-hub")>()),
  liveHub: { watch: () => () => {} },
}));

import { useAgentWaitingStore, waitingBySession } from "../lib/agent-waiting";
import { handleOfAgentKey } from "../lib/session-of-agent-key";
import { resetTileProblemsFlagForTests } from "../lib/tile-problems-flag";
import { useProblemTabMark } from "./agent-tab-problem";
import { TileTabFrame, TileTabsContext, type TileTabsView } from "./tile-tab-frame";
import { tabFaceOfKey } from "./tile-tab-faces";

const DEV = "agent:acme:default/dev";
const QA = "agent:acme:default/qa";
const SHELL = "term-1";
const KEYS = [SHELL, DEV, QA];
const cells: CellTabsMap = new Map([["c1", { keys: KEYS, active: SHELL }]]);
const view: TileTabsView = {
  cells,
  describe: (key) => tabFaceOfKey(key),
  onSelect: vi.fn(),
  onClose: vi.fn(),
};
const handleOf = (name: string) => handleOfAgentKey(`agent:acme:default/${name}`)!;
const row = (name: string, state = "running") =>
  ({
    handle: handleOf(name),
    sessionId: `s-${name}`,
    state,
    displayName: name,
    machine: name === "qa" ? "box" : null,
  }) as SessionListRow;
const crash = (name: string) =>
  act(() => {
    projectSessionStatus(`s-${name}`, "crashed", {
      handle: handleOf(name),
      alive: false,
    });
  });

beforeEach(() => {
  flag.on = true;
  resetTileProblemsFlagForTests();
  resetSessionProjection();
  useAgentWaitingStore.setState({ bySession: new Map() });
  useInboxSessionsStore.setState({ sessions: [row("dev"), row("qa")] });
});
afterEach(() => resetTileProblemsFlagForTests());

describe("an agent tab's problem mark", () => {
  it("marks a crashed agent's face failed and an offline one's offline, and no other", async () => {
    const { result } = renderHook(() => useProblemTabMark(KEYS));
    const dev = tabFaceOfKey(DEV);
    await waitFor(() => expect(result.current).toBeDefined());
    expect(result.current(dev)).toBe(dev);
    crash("dev");
    act(() => useInboxSessionsStore.setState({ sessions: [row("dev"), row("qa", "offline")] }));
    await waitFor(() => expect(result.current(dev).fullName).toBe("default/dev · acme, crashed"));
    expect(result.current(dev).problem).toBe("crashed");
    expect(result.current(tabFaceOfKey(QA)).fullName).toBe("default/qa · acme, machine offline");
    const shell = tabFaceOfKey(SHELL);
    expect(result.current(shell)).toBe(shell);
  });

  it("draws one mark per tab: the face's while it has a session, else its own", async () => {
    crash("dev");
    act(() => useInboxSessionsStore.setState({ sessions: [row("dev"), row("qa", "offline")] }));
    render(
      <TooltipProvider>
        <TileTabsContext.Provider value={view}>
          <TileTabFrame tileKey={SHELL}>
            <div data-testid="body" />
          </TileTabFrame>
        </TileTabsContext.Provider>
      </TooltipProvider>,
    );
    const frame = screen.getByTestId("body").closest("[data-tile-frame]") as HTMLElement;
    const marks = (tab: HTMLElement) =>
      [...tab.querySelectorAll("[data-mark]")].map((el) => el.getAttribute("data-mark"));
    // A crashed agent whose session is still listed: its face says crashed, and the tab adds none.
    const dev = await within(frame).findByRole("tab", { name: "default/dev · acme, crashed" });
    await waitFor(() => expect(marks(dev)).toEqual(["crashed"]));
    expect(dev.querySelector("[data-tile-tab-problem]")).toBeNull();
    // An offline machine's agent still has its session, so its face carries the mark; the tab
    // adds the words alone.
    const qa = within(frame).getByRole("tab", { name: "default/qa · acme, machine offline" });
    expect(qa.querySelector("[data-tile-tab-problem]")).toBeNull();
    // Once the crashed agent's session has exited, its face has none to mark: the tab's says so.
    act(() =>
      useInboxSessionsStore.setState({ sessions: [row("dev", "exited"), row("qa", "offline")] }),
    );
    await waitFor(() => expect(marks(dev)).toEqual(["crashed"]));
    expect(dev.querySelector('[data-tile-tab-problem="crashed"]')).not.toBeNull();
  });

  it("gives way to the waiting mark", async () => {
    act(() =>
      useAgentWaitingStore.setState({
        bySession: waitingBySession([{ id: "q", kind: "question", session: "s-qa" }]),
      }),
    );
    act(() => useInboxSessionsStore.setState({ sessions: [row("dev"), row("qa", "offline")] }));
    render(
      <TooltipProvider>
        <TileTabsContext.Provider value={view}>
          <TileTabFrame tileKey={SHELL}>
            <div data-testid="body" />
          </TileTabFrame>
        </TileTabsContext.Provider>
      </TooltipProvider>,
    );
    const frame = screen.getByTestId("body").closest("[data-tile-frame]") as HTMLElement;
    const tab = await within(frame).findByRole("tab", {
      name: "default/qa · acme, machine offline, waiting for you",
    });
    expect(tab.querySelector("[data-tile-tab-waiting]")).not.toBeNull();
  });

  it("marks nothing with the tiles flag off", async () => {
    flag.on = false;
    crash("dev");
    const { result } = renderHook(() => useProblemTabMark(KEYS));
    await act(async () => {});
    const dev = tabFaceOfKey(DEV);
    expect(result.current(dev)).toBe(dev);
  });
});
