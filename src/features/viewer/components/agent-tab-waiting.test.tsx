// SPDX-License-Identifier: MIT
import { act, render, renderHook, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";
import type { SessionListRow } from "@/tauri/commands";

vi.mock("@/features/dashboard/lib/live-hub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/dashboard/lib/live-hub")>()),
  liveHub: { watch: () => () => {} },
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));

import { useCellTabs } from "@/features/shell/components/use-cell-tabs";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import { useAgentWaitingStore, waitingBySession } from "../lib/agent-waiting";
import { useWaitingTabMark } from "./agent-tab-waiting";
import { TileTabFrame, TileTabsContext, type TileTabsView } from "./tile-tab-frame";
import { tabFaceOfKey } from "./tile-tab-faces";

const DEV = "agent:acme:default/dev";
const QA = "agent:acme:default/qa";
const SHELL = "term-1";
const cells: CellTabsMap = new Map([
  ["c1", { keys: [SHELL, DEV], active: SHELL }],
  ["c2", { keys: [QA], active: QA }],
]);
const view: TileTabsView = {
  cells,
  describe: (key) => tabFaceOfKey(key),
  onSelect: vi.fn(),
  onClose: vi.fn(),
};
const row = (name: string, sessionId: string) =>
  ({
    handle: `_worker/acme/default/${name}`,
    sessionId,
    state: "running",
    displayName: name,
  }) as SessionListRow;
const waitOn = (...sessions: string[]) =>
  act(() =>
    useAgentWaitingStore.setState({
      bySession: waitingBySession(
        sessions.map((session) => ({ id: session, kind: "question", session })),
      ),
    }),
  );

beforeEach(() => {
  useAgentWaitingStore.setState({ bySession: new Map() });
  useInboxSessionsStore.setState({ sessions: [row("dev", "s-dev"), row("qa", "s-qa")] });
});

describe("a waiting agent's tab mark", () => {
  it("marks the face of an agent that waits on you, and only that face", () => {
    const { result } = renderHook(() => useWaitingTabMark(cells.get("c1")!.keys));
    const face = tabFaceOfKey(DEV);
    expect(result.current(face)).toBe(face);
    waitOn("s-dev");
    expect(result.current(face)).toMatchObject({ key: DEV, name: "dev", waiting: true });
    expect(result.current(tabFaceOfKey(SHELL)).waiting).toBeUndefined();
  });

  it("per bar: an agent's waiting commits only the frame whose bar holds it, and no body", () => {
    const commits = { c1: 0, c2: 0 };
    const bodyRendered = vi.fn();
    const Body = ({ cell }: { cell: "c1" | "c2" }) => {
      bodyRendered(cell);
      return <div data-testid={`body-${cell}`} />;
    };
    render(
      <TileTabsContext.Provider value={view}>
        <Profiler id="tile:c1" onRender={() => (commits.c1 += 1)}>
          <TileTabFrame tileKey={SHELL}>
            <Body cell="c1" />
          </TileTabFrame>
        </Profiler>
        <Profiler id="tile:c2" onRender={() => (commits.c2 += 1)}>
          <TileTabFrame tileKey={QA}>
            <Body cell="c2" />
          </TileTabFrame>
        </Profiler>
      </TileTabsContext.Provider>,
    );
    const qaBody = screen.getByTestId("body-c2");
    commits.c1 = commits.c2 = 0;
    bodyRendered.mockClear();
    waitOn("s-qa");
    expect(commits).toEqual({ c1: 0, c2: 1 });
    expect(bodyRendered).not.toHaveBeenCalled();
    expect(screen.getByTestId("body-c2")).toBe(qaBody);
    const frame = qaBody.closest("[data-tile-frame]") as HTMLElement;
    const tab = within(frame).getByRole("tab", { name: "default/qa · acme, waiting for you" });
    expect(tab.querySelector("[data-tile-tab-waiting]")).not.toBeNull();
    // An item about an agent neither bar holds commits nothing.
    commits.c1 = commits.c2 = 0;
    waitOn("s-qa", "s-ux");
    expect(commits).toEqual({ c1: 0, c2: 0 });
  });

  it("the window's cell tabs hand the frames the same view while the waiting set changes", () => {
    useTileCellTabs.setState({ byTeam: {} });
    useTileCellTabs.getState().update("acme:default", () => new Map(cells));
    const { result } = renderHook(() => useCellTabs("acme:default"));
    const before = result.current.view;
    waitOn("s-dev");
    waitOn("s-dev", "s-qa");
    waitOn();
    expect(result.current.view).toBe(before);
  });
});
