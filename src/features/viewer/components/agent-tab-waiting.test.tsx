// SPDX-License-Identifier: MIT
import { act, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";
import type { SessionListRow } from "@/tauri/commands";

vi.mock("@/features/dashboard/lib/live-hub", () => ({
  liveHub: { watch: () => () => {} },
}));

import { useAgentWaitingStore, waitingBySession } from "../lib/agent-waiting";
import { useWaitingTabMarks } from "./agent-tab-waiting";
import { TileTabBar } from "./tile-tab-bar";
import type { TileTabsView } from "./tile-tab-frame";
import { tabFaceOfKey } from "./tile-tab-faces";

const DEV = "agent:acme:default/dev";

const SHELL = "term-1";
const cells: CellTabsMap = new Map([["c1", { keys: [SHELL, DEV], active: SHELL }]]);
const view = { cells, describe: (key: string) => tabFaceOfKey(key) } as unknown as TileTabsView;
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
  it("marks the tab of an agent that waits on you, and only that tab", () => {
    const { result } = renderHook(() => useWaitingTabMarks(view, cells));
    expect(result.current).toBe(view);
    waitOn("s-dev");
    expect(result.current.describe(DEV)).toMatchObject({ key: DEV, name: "dev", waiting: true });
    expect(result.current.describe(SHELL).waiting).toBeUndefined();
    waitOn();
    expect(result.current).toBe(view);
  });

  it("an item about an agent no tab holds hands the bars the same view", () => {
    const { result } = renderHook(() => useWaitingTabMarks(view, cells));
    waitOn("s-dev");
    const marked = result.current;
    waitOn("s-dev", "s-qa");
    expect(result.current).toBe(marked);
  });

  it("draws the mark after the name and says it in the tab's name", () => {
    waitOn("s-dev");
    const { result } = renderHook(() => useWaitingTabMarks(view, cells));
    render(
      <TileTabBar
        tabs={[SHELL, DEV].map((k) => result.current.describe(k))}
        activeKey={SHELL}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const tab = screen.getByRole("tab", { name: "default/dev · acme, waiting for you" });
    expect(tab.querySelector("[data-tile-tab-waiting]")).not.toBeNull();
    expect(
      screen.getByRole("tab", { name: SHELL }).querySelector("[data-tile-tab-waiting]"),
    ).toBeNull();
  });
});
