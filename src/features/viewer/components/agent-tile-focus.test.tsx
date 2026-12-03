// SPDX-License-Identifier: MIT
/**
 * The focus rule on agent tiles: the focused tile's frames carry the focus edge, tinted bar and
 * accent-ringed selected tab (`styles/tile-focus.css`) whether the tile shows its agent's chat or its CLI,
 * and the rule sits on the tile ⌘I flips, moving with it. The frames read the focused tile the
 * way the tile host does; ⌘I reads it through `focusedTileOf`, over the real stores.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  getTilesEnabled: vi.fn(async () => true),
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { TileHost } from "@/shared/tiling/tile-host";
import { row } from "@/shared/tiling/tile-host.test-util";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";
import type { SessionListRow } from "@/tauri/commands";

import { flipFocusedAgentTile } from "../lib/agent-tile-keys";
import { readTileKeysFlag, resetTileKeysForTests } from "../lib/tile-key-actions";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { resetAgentTileViewsForTests } from "../stores/agent-tile-view";
import { TileTabFrame, TileTabsContext, type TileTabsView } from "./tile-tab-frame";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const DEV = "agent:acme:default/dev";
const QA = "agent:acme:default/qa";
const SESSION: Record<string, string> = { [DEV]: "sid-dev", [QA]: "sid-qa" };

/** An agent body that says which view its tile shows. */
function ViewBody({ tileKey }: { tileKey: string }) {
  const chat = useAgentInboxRailStore((s) => s.bySession[SESSION[tileKey]]?.shown === true);
  return <div data-view-of={tileKey}>{chat ? "chat" : "cli"}</div>;
}

function Tiles() {
  const focused = useTileFocus((s) => focusOfTeam(s.byTeam, TEAM).focused);
  const view: TileTabsView = {
    cells: new Map(),
    describe: (key) => ({ key, kind: "agent", name: key }),
    onSelect: vi.fn(),
    onClose: vi.fn(),
    focused,
  };
  return (
    <TooltipProvider>
      <TileTabsContext.Provider value={view}>
        <TileHost
          node={row(DEV, QA)}
          renderBody={(key) => <ViewBody tileKey={key} />}
          wrapBody={TileTabFrame}
          cellTabs={view.cells}
          onSizesCommit={vi.fn()}
        />
      </TileTabsContext.Provider>
    </TooltipProvider>
  );
}

const frameOf = (key: string) =>
  document.querySelector<HTMLElement>(`[data-tile-frame="${CSS.escape(key)}"]`)!;
const viewOf = (key: string) =>
  document.querySelector(`[data-view-of="${CSS.escape(key)}"]`)!.textContent;
const focusedFrames = () =>
  [...document.querySelectorAll("[data-tile-focused]")].map((el) =>
    el.getAttribute("data-tile-frame"),
  );

beforeEach(async () => {
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetAgentTileViewsForTests();
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useViewerStore.setState({
    workspaces: { [TEAM]: [] },
    foregroundLayout: { [TEAM]: { preset: "custom", root: row(DEV, QA) } } as never,
    foregroundLayoutByRail: {},
  });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
  useInboxSessionsStore.setState({
    sessions: Object.entries(SESSION).map(
      ([key, sessionId]) =>
        ({
          handle: `_worker/acme/default/${key.slice(key.lastIndexOf("/") + 1)}`,
          sessionId,
          state: "running",
        }) as SessionListRow,
    ),
  });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sid-dev": "claude", "sid-qa": "claude" },
  });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
});

describe("the focus rule on agent tiles", () => {
  it("stays on the focused agent tile in its chat and in its CLI, and moves with ⌘I's target", () => {
    render(<Tiles />);
    act(() => useTileFocus.getState().focusTile(TEAM, DEV));
    expect(focusedFrames()).toEqual([DEV]);
    expect(viewOf(DEV)).toBe("cli");

    act(() => void flipFocusedAgentTile(TEAM));
    expect(viewOf(DEV)).toBe("chat");
    expect(focusedFrames()).toEqual([DEV]);
    act(() => void flipFocusedAgentTile(TEAM));
    expect(viewOf(DEV)).toBe("cli");
    expect(focusedFrames()).toEqual([DEV]);

    // Focus moves to QA: the rule goes with it, and ⌘I now flips QA alone.
    act(() => useTileFocus.getState().focusTile(TEAM, QA));
    expect(focusedFrames()).toEqual([QA]);
    act(() => void flipFocusedAgentTile(TEAM));
    expect(viewOf(QA)).toBe("chat");
    expect(viewOf(DEV)).toBe("cli");
    expect(frameOf(QA).hasAttribute("data-tile-focused")).toBe(true);
    expect(frameOf(DEV).hasAttribute("data-tile-focused")).toBe(false);
  });
});
