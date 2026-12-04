// SPDX-License-Identifier: MIT
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { useLaunchSheetStore } from "@/features/agents/lib/launch-sheet";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { workspaceGroupKey } from "@/shared/lib/workspace-key";
import { readEpicRepos, setEpicRepos } from "@/tauri/commands";
import { syncStripSlots, resetStripSlotsForTests } from "../stores/strip-slots-store";

/** The tiles flag: off but for the bottom slot's cases, which run with the tile host. */
const tiles = vi.hoisted(() => ({ on: false }));
vi.mock("@/shared/lib/tiles-enabled", () => ({
  tilesEnabled: () => Promise.resolve(tiles.on),
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);
vi.mock("../hooks/use-waiting-set", async (original) => ({
  ...(await original<typeof import("../hooks/use-waiting-set")>()),
  useWaitingItems: () => [],
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  readEpicRepos: vi.fn(async () => []),
  setEpicRepos: vi.fn(async (_path: string, repos: string[]) => repos),
}));

const content = vi.hoisted(() => ({ kind: "loading" }));
vi.mock("@/shared/hooks/use-team-content-context", () => ({
  useTeamContentContext: () =>
    content.kind === "ready"
      ? { kind: "ready", source: { teamContentPath: "/team" } }
      : { kind: content.kind, error: "Unavailable" },
}));
vi.mock("./workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: () => <div data-testid="panels" />,
  WorkspaceInitOverlay: () => null,
  WorkspaceLeafBody: () => null,
  TerminalTabBody: () => null,
}));
vi.mock("./agent-run-output-host", () => ({
  AgentRunOutputHost: ({ visible }: { visible?: boolean }) => (
    <div data-testid="run-review-host" data-shown={String(visible)} />
  ),
}));
import { SlotFrame } from "@/features/shell/slots/slot-frame";
import { GlobalCli } from "./global-cli";
import { OpenWorkStrip } from "./open-work-strip";

const originalActions = {
  openWorkspace: useViewerStore.getState().openWorkspace,
  addTerminalTab: useViewerStore.getState().addTerminalTab,
  reopenSoftClosedWorkspace: useViewerStore.getState().reopenSoftClosedWorkspace,
};
const TEAM = "acme:alpha";
const workspace = {
  id: "focused",
  kind: "generic" as const,
  cwd: "/focused",
  status: "ready" as const,
};
/** Renders the CLI once the tiles flag is read (off but in the slot's cases), as the section
 *  waits for it. */
const mount = async () => {
  const view = render(
    <TooltipProvider>
      <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={false} strip={null}>
        <GlobalCli teamKey={TEAM} />
      </SlotFrame>
    </TooltipProvider>,
  );
  await act(async () => {});
  return view;
};

beforeEach(() => {
  tiles.on = false;
  resetStripSlotsForTests();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installMockBackend();
  content.kind = "loading";
  useLaunchSheetStore.getState().close();
  vi.mocked(readEpicRepos).mockReset().mockResolvedValue([]);
  vi.mocked(setEpicRepos).mockClear();
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "alpha" });
  useViewerStore.setState({
    ...originalActions,
    openedTeams: [TEAM],
    workspaces: {},
    activeWorkspace: {},
    softClosedWorkspaces: {},
    foregroundLayout: {},
    foregroundLayoutByRail: {},
    trayMode: {},
    layoutMode: "console",
    terminalVisible: true,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  ["loading", "Loading team content"],
  ["unavailable", "Team content is unavailable"],
  ["no-teams", "Create a team to start an agent."],
])("explains and disables Start while team content is %s", async (kind, copy) => {
  content.kind = kind;
  await mount();
  expect(screen.getByRole("button", { name: "Start an agent" })).toBeDisabled();
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent(copy);
  if (kind === "no-teams") expect(status).not.toHaveTextContent("unavailable");
});

it("starts an agent through the real GlobalCli by the dock's launch path, not a plain shell", async () => {
  content.kind = "ready";
  const add = vi.spyOn(useViewerStore.getState(), "addTerminalTab").mockResolvedValue(undefined);
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
  expect(useLaunchSheetStore.getState().request).toEqual({ teamKey: TEAM, task: "" });
  expect(add).not.toHaveBeenCalled();
});

it("offers Start with a focused minimized workspace, even without loaded team content", async () => {
  useViewerStore.setState({
    activeWorkspace: { [TEAM]: workspace.id },
    softClosedWorkspaces: { [TEAM]: { [workspace.id]: { workspace } } },
  });
  await mount();
  expect(screen.getByRole("button", { name: "Start an agent" })).toBeEnabled();
  act(() => fireEvent.click(screen.getByRole("button", { name: "Start an agent" })));
  expect(useLaunchSheetStore.getState().request).toEqual({ teamKey: TEAM, task: "" });
});

it("keeps the CLI host while isolating repo-card state across teams with colliding workspace ids", async () => {
  const other = "acme:beta";
  let finishRead: (repos: string[]) => void = () => {};
  const slowRead = new Promise<string[]>((resolve) => {
    finishRead = resolve;
  });
  vi.mocked(readEpicRepos).mockImplementation(async (path) =>
    path === "/alpha/epic.md" ? ["alpha/repo"] : slowRead,
  );
  const epicA = { ...workspace, epicDirPath: "epic", epicDocPath: "/alpha/epic.md" };
  const epicB = { ...workspace, epicDirPath: "epic", epicDocPath: "/beta/epic.md" };
  useViewerStore.setState({
    workspaces: { [TEAM]: [epicA], [other]: [epicB] },
    activeWorkspace: { [TEAM]: workspace.id, [other]: workspace.id },
    epicReposOpen: { [workspaceGroupKey(other, workspace.id)]: true },
  });
  const { rerender } = await mount();
  const host = screen.getByTestId("global-cli");
  // Let the initial nonempty evaluation settle, then manually open the card.
  await act(async () => {});
  act(() =>
    useViewerStore.getState().setEpicReposOpen(workspaceGroupKey(TEAM, workspace.id), true),
  );
  expect(await screen.findByText("alpha/repo")).toBeInTheDocument();
  act(() => useOrgStore.setState({ activeTeamName: "beta" }));
  rerender(
    <TooltipProvider>
      <SlotFrame area="bottom" label="Bottom" teamKey={other} asSlot={false} strip={null}>
        <GlobalCli teamKey={other} />
      </SlotFrame>
    </TooltipProvider>,
  );
  expect(screen.getByTestId("global-cli")).toBe(host);
  // Team alpha stays warm, hidden, and draws no card; team beta never shows alpha's.
  expect(screen.queryByText("alpha/repo")).not.toBeInTheDocument();
  await act(async () => finishRead([]));
  expect(screen.queryByText("alpha/repo")).not.toBeInTheDocument();
  expect(setEpicRepos).not.toHaveBeenCalled();
});

it("passes collapsed CLI visibility to the retained run review host", async () => {
  await mount();
  expect(screen.getByTestId("run-review-host")).toHaveAttribute("data-shown", "true");
  act(() => useViewerStore.setState({ layoutMode: "viewer", terminalVisible: false }));
  expect(screen.getByTestId("run-review-host")).toHaveAttribute("data-shown", "false");
});

it("as the bottom slot, the empty state shows and Start works", async () => {
  content.kind = "ready";
  tiles.on = true;
  useViewerStore.setState({ layoutMode: "shared", terminalVisible: false });
  act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
  try {
    await mount();
    expect(screen.getByTestId("run-review-host")).toHaveAttribute("data-shown", "true");
    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    expect(useLaunchSheetStore.getState().request).toEqual({ teamKey: TEAM, task: "" });
  } finally {
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));
  }
});

it("as the bottom slot, ⌘\\'s collapse hides the retained run review host", async () => {
  tiles.on = true;
  act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
  try {
    await mount();
    expect(screen.getByTestId("run-review-host")).toHaveAttribute("data-shown", "true");
    act(() => useViewerStore.setState({ layoutMode: "viewer", terminalVisible: false }));
    expect(screen.getByTestId("run-review-host")).toHaveAttribute("data-shown", "false");
  } finally {
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));
  }
});

it("as the bottom slot with no workspace: the strip with no chip, then the empty state", async () => {
  content.kind = "ready";
  tiles.on = true;
  // A workspace was open and closed: its place goes with it, as the last one.
  syncStripSlots(TEAM, ["gone"]);
  act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true }));
  try {
    render(
      <TooltipProvider>
        <SlotFrame
          area="bottom"
          label="Bottom"
          teamKey={TEAM}
          asSlot
          strip={<OpenWorkStrip teamKey={TEAM} />}
        >
          <GlobalCli teamKey={TEAM} hostTiles />
        </SlotFrame>
      </TooltipProvider>,
    );
    await act(async () => new Promise((r) => setTimeout(r)));
    const box = document.querySelector('[data-workspace-slot="bottom"]')!;
    const strip = screen.getByTestId("open-work-strip");
    expect(box.firstElementChild).toBe(strip);
    expect(box.querySelectorAll("[data-tile-host-mount]")).toHaveLength(1);
    // The strip holds no chip and no place to focus but its + and group menu; no Arrange.
    expect(strip.querySelector('[data-strip-item="chip"], [data-strip-item="empty"]')).toBeNull();
    expect(strip.querySelectorAll("button")).toHaveLength(2);
    expect(within(strip).getByRole("button", { name: "New workspace in Bottom" })).toBeEnabled();
    expect(within(strip).getByRole("button", { name: /^Group menu/ })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /arrange/i })).toBeNull();
    // Below it, the empty state, with Start.
    const emptyState = screen.getByTestId("terminal-empty-state");
    expect(
      strip.compareDocumentPosition(emptyState) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start an agent" }));
    expect(useLaunchSheetStore.getState().request).toEqual({ teamKey: TEAM, task: "" });
  } finally {
    act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false }));
  }
});
