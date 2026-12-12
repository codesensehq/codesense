// SPDX-License-Identifier: MIT
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const file = vi.hoisted(() => ({
  text: "---\nstatus: in-progress\ntitle: Pins per window\n---\n",
}));
const acts = vi.hoisted(() => ({
  close: vi.fn(),
  hide: vi.fn(),
  expand: vi.fn(() => true),
  unread: 0,
}));

vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (orig) => ({
  ...(await orig<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("@/features/workspace-chat/hooks/use-room-unread-for-you", () => ({
  useRoomUnreadForYou: () => acts.unread,
}));
vi.mock("../lib/story-workspace-app", () => ({ closeAndKeepInApp: acts.close }));
vi.mock("../lib/tile-key-actions", async (orig) => ({
  ...(await orig<typeof import("../lib/tile-key-actions")>()),
  toggleTileExpand: acts.expand,
}));
vi.mock("../lib/terminal-close", () => ({ hideWorkspace: acts.hide }));
const party = vi.hoisted(() => ({ chat: vi.fn(), tab: vi.fn(() => true) }));
vi.mock("../lib/open-party-tab", () => ({ openPartyChat: party.chat, openPartyTab: party.tab }));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  readFile: async () => file.text,
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useTileExpand } from "@/shared/stores/tile-expand";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { sampleDayRows } from "../lib/story-workspace.test-util";
import { isMac } from "@/shared/lib/shortcuts/keystroke";

import { StoryWorkspacePartyButton } from "./workspace-party-button";
import { StoryWorkspaceHeader, WorkspaceHeader } from "./workspace-header";

const TEAM = "acme:delivery";
const WS = { id: "ws-431", kind: "story", storyId: "431", storyFilePath: "/c/431.md" } as Workspace;
const LEAD = "_worker/acme/delivery/story-431";

/** The lead holds the workspace's room, so Party is live. */
function withRoom() {
  useInboxSessionsStore.setState({
    sessions: sampleDayRows().map((r) =>
      r.handle === LEAD ? { ...r, chatWorkspaceId: "story:431" } : r,
    ),
  });
}

async function renderHeader() {
  render(
    <TooltipProvider>
      <WorkspaceHeader teamKey={TEAM} workspace={WS} storyId="431" />
    </TooltipProvider>,
  );
  await act(async () => {});
}

/** Opens ⋯ and returns its menu. */
async function openMore() {
  fireEvent.pointerDown(screen.getByTestId("workspace-header-more"), {
    button: 0,
    pointerType: "mouse",
  });
  await act(async () => {});
  return screen.findByRole("menu");
}

const merged = () => {
  file.text = "---\nstatus: done\n---\n";
};

beforeEach(() => {
  vi.clearAllMocks();
  acts.unread = 0;
  file.text = "---\nstatus: in-progress\ntitle: Pins per window\n---\n";
  useTileExpand.getState().restore(TEAM);
  useInboxSessionsStore.setState({ sessions: sampleDayRows() });
});

describe("WorkspaceHeader", () => {
  it("is one line: the name, ◉ Party with its unread, ⋯ and close (no app-wide bar holds Party)", async () => {
    acts.unread = 3;
    withRoom();
    await renderHeader();
    expect(screen.getByRole("toolbar", { name: "Workspace header" })).toBeTruthy();
    expect(screen.getByTestId("workspace-header-name").textContent).toBe("Pins per window");
    expect(screen.getByTestId("workspace-header-party-badge").textContent).toBe("3");
    const row = [...screen.getByTestId("workspace-header").children].map((c) =>
      c.getAttribute("data-testid"),
    );
    expect(row).toEqual([
      "workspace-header-name",
      "workspace-header-drag-space",
      "workspace-header-party",
      "workspace-header-more",
      "workspace-header-close",
    ]);
    // On macOS the header's empty space drags the window; elsewhere the OS's title bar does.
    expect(screen.getByTestId("workspace-header-drag-space").dataset.windowDrag).toBe(
      isMac() ? "" : undefined,
    );
    fireEvent.click(screen.getByTestId("workspace-header-party"));
    expect(party.tab).toHaveBeenCalled();
    for (const gone of ["diff", "stage", "team", "threads", "merged", "needs", "chain", "id"]) {
      expect(screen.queryByTestId(`workspace-header-${gone}`)).toBeNull();
    }
    expect(screen.getByTestId("workspace-header").textContent).not.toMatch(/\$|Diff|Team|threads/);
  });

  it("draws the group's one box expand between ⋯ and close, the same icon in both states", async () => {
    const onMaximize = vi.fn();
    render(
      <TooltipProvider>
        <WorkspaceHeader
          teamKey={TEAM}
          workspace={WS}
          storyId="431"
          controls={{ onMaximize, maximized: false, canMaximize: true }}
        />
      </TooltipProvider>,
    );
    await act(async () => {});
    const row = [...screen.getByTestId("workspace-header").children].map(
      (c) => c.getAttribute("data-testid") ?? c.getAttribute("aria-label"),
    );
    expect(row).toEqual([
      "workspace-header-name",
      "workspace-header-drag-space",
      "workspace-header-party",
      "workspace-header-more",
      "Maximize tile group",
      "workspace-header-close",
    ]);
    const expand = screen.getByRole("button", { name: "Maximize tile group" });
    expect(expand.querySelector("svg.lucide-maximize")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /tile group$/ })).toHaveLength(1);
    fireEvent.click(expand);
    expect(onMaximize).toHaveBeenCalledOnce();
  });

  it("the Party chip is a story workspace's, with its unread, and none for a folder workspace", async () => {
    acts.unread = 3;
    withRoom();
    render(
      <TooltipProvider>
        <StoryWorkspacePartyButton teamKey={TEAM} workspace={WS} />
      </TooltipProvider>,
    );
    await act(async () => {});
    expect(screen.getByTestId("workspace-header-party-badge").textContent).toBe("3");
    fireEvent.click(screen.getByTestId("workspace-header-party"));
    expect(party.tab).toHaveBeenCalled();
    cleanup();
    render(
      <StoryWorkspacePartyButton
        teamKey={TEAM}
        workspace={{ id: "ws-dir", kind: "generic", cwd: "/w" } as Workspace}
      />,
    );
    expect(screen.queryByTestId("workspace-header-party")).toBeNull();
  });

  it("has no minimize or maximize, and a double-click on empty header space does nothing", async () => {
    await renderHeader();
    for (const name of ["Minimize", "Maximize", "Restore"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.doubleClick(screen.getByTestId("workspace-header"));
    expect(acts.expand).not.toHaveBeenCalled();
    expect(acts.hide).not.toHaveBeenCalled();
  });

  it("closes without a question before the story merges", async () => {
    acts.close.mockResolvedValue({ closed: true, ended: [] });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });
    expect(acts.close).toHaveBeenCalledWith(TEAM, "ws-431", "431", {
      merged: false,
      endBusy: false,
    });
    expect(screen.queryByTestId("workspace-header-close-confirm")).toBeNull();
  });

  it("asks after the merge, naming the agents closing ends, and Cancel closes nothing", async () => {
    merged();
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });
    const confirm = await screen.findByTestId("workspace-header-close-confirm");
    expect(confirm.textContent).toContain(
      "Close 431? This ends 431 story lead, ux, design, architect. The layout is saved.",
    );
    expect(acts.close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(acts.close).not.toHaveBeenCalled();
  });

  it("ends the agents and closes on Close after the merge", async () => {
    merged();
    acts.close.mockResolvedValue({ closed: true, ended: [] });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });
    await act(async () => {
      fireEvent.click(
        within(await screen.findByTestId("workspace-header-close-confirm")).getByRole("button", {
          name: "Close",
        }),
      );
    });
    expect(acts.close).toHaveBeenCalledWith(TEAM, "ws-431", "431", {
      merged: true,
      endBusy: false,
    });
  });

  it("says why a merged close did not close when the agent list is unloaded", async () => {
    merged();
    acts.close.mockResolvedValueOnce({ closed: false, reason: "sessionsUnknown" });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });
    await act(async () => {
      fireEvent.click(
        within(await screen.findByTestId("workspace-header-close-confirm")).getByRole("button", {
          name: "Close",
        }),
      );
    });
    expect(screen.getByTestId("workspace-header-close-error").textContent).toContain(
      "hasn't loaded",
    );
  });

  it("names an agent that would not end", async () => {
    merged();
    acts.close.mockResolvedValueOnce({
      closed: false,
      reason: "notEnded",
      ended: [],
      failed: [{ handle: LEAD, name: "431 story lead", error: "x" }],
    });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });
    await act(async () => {
      fireEvent.click(
        within(await screen.findByTestId("workspace-header-close-confirm")).getByRole("button", {
          name: "Close",
        }),
      );
    });
    expect(screen.getByTestId("workspace-header-close-error").textContent).toBe(
      "Couldn't end 431 story lead; the workspace stays open.",
    );
  });

  const busyThenClosed = () => {
    merged();
    acts.close.mockResolvedValueOnce({
      closed: false,
      reason: "busyAgent",
      busy: [{ handle: LEAD, name: "431 story lead" }],
    });
    acts.close.mockResolvedValue({ closed: true, ended: [] });
  };
  const pressClose = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
    });
    await act(async () => {
      fireEvent.click(
        within(await screen.findByTestId("workspace-header-close-confirm")).getByRole("button", {
          name: "Close",
        }),
      );
    });
  };

  it("gives three choices for a busy agent, and End now ends it", async () => {
    busyThenClosed();
    await renderHeader();
    await pressClose();
    const confirm = screen.getByTestId("workspace-header-close-confirm");
    expect(confirm.textContent).toContain("431 story lead is still working.");
    expect([...confirm.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Close when done",
      "End now",
      "Cancel",
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "End now" }));
    });
    expect(acts.close).toHaveBeenLastCalledWith(TEAM, "ws-431", "431", {
      merged: true,
      endBusy: true,
    });
  });

  it("closes when the working agent is done", async () => {
    busyThenClosed();
    await renderHeader();
    await pressClose();
    fireEvent.click(screen.getByRole("button", { name: "Close when done" }));
    expect(acts.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      useInboxSessionsStore.setState({
        sessions: sampleDayRows().map((r) =>
          r.handle.endsWith("/story-431") ? { ...r, state: "idle" as const } : r,
        ),
      });
    });
    expect(acts.close).toHaveBeenCalledTimes(2);
    expect(acts.close).toHaveBeenLastCalledWith(TEAM, "ws-431", "431", {
      merged: true,
      endBusy: false,
    });
  });

  it("holds exactly Open Party, Copy link and Undo layout change under ⋯", async () => {
    withRoom();
    await renderHeader();
    const menu = await openMore();
    expect(
      [...menu.querySelectorAll("[role=menuitem]")].map((i) =>
        i.textContent?.replace(/[⌘⌥⇧⌃].*$/u, ""),
      ),
    ).toEqual(["Open Party", "Copy link", "Undo layout change"]);
  });

  it("opens the room from Open Party, as ⌥⌘G does", async () => {
    withRoom();
    await renderHeader();
    await openMore();
    fireEvent.click(await screen.findByTestId("workspace-header-party-chat"));
    await act(async () => {});
    expect(party.chat).toHaveBeenCalledWith(TEAM, WS);
  });

  it("dims Open Party with its reason while no agent has joined", async () => {
    useInboxSessionsStore.setState({ sessions: [] });
    await renderHeader();
    await openMore();
    const item = await screen.findByTestId("workspace-header-party-chat");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    await act(async () => {});
    expect(party.chat).not.toHaveBeenCalled();
  });

  it("copies the link", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await renderHeader();
    await openMore();
    fireEvent.click(await screen.findByTestId("workspace-header-copy-link"));
    expect(writeText).toHaveBeenCalledWith("/c/431.md");
  });
});

describe("StoryWorkspaceHeader on a workspace with no story of its own", () => {
  const NAMED = { id: "ws:bug-hunt", kind: "named", cwd: "/repo", storyId: "431" } as Workspace;
  const CONTEXT = {
    id: "cw_one",
    kind: "context",
    contextWorktreeId: "cw_one",
    contextWorktreeName: "Sprint",
    cwd: "/wt/one",
    storyId: "77",
  } as Workspace;
  const FOLDER = { id: "generic:/scratch", kind: "generic", cwd: "/scratch" } as Workspace;
  const EPIC = { id: "epic-e1", kind: "epic", cwd: "/wt/epic", storyId: "E1" } as Workspace;

  it.each([NAMED, CONTEXT, FOLDER, EPIC])(
    "draws the plain group header: its label, –, the box and Close, and no Party (%#)",
    (ws) => {
      useInboxSessionsStore.setState({
        sessions: sampleDayRows().map((r, i) => (i === 0 ? { ...r, chatWorkspaceId: ws.id } : r)),
      });
      useViewerStore.setState({ workspaces: { [TEAM]: [ws] }, activeWorkspace: { [TEAM]: ws.id } });
      render(
        <StoryWorkspaceHeader
          teamKey={TEAM}
          workspaceId={ws.id}
          controls={{ onMaximize: vi.fn() }}
        />,
      );
      const header = screen.getByTestId("workspace-header");
      expect(within(header).getByTestId("workspace-header-name").textContent).not.toMatch(/^cw_/);
      expect(within(header).getByRole("button", { name: "Maximize tile group" })).toBeTruthy();
      expect(within(header).getByRole("button", { name: "Close" })).toBeTruthy();
      expect(screen.queryByTestId("workspace-header-party")).toBeNull();
    },
  );

  it("names the group as its tile's view does, and renames it in place as any group", () => {
    const foreman = { id: "ws:foreman--home", kind: "named", cwd: "/docs" } as Workspace;
    useViewerStore.setState({
      workspaces: { [TEAM]: [foreman] },
      activeWorkspace: { [TEAM]: foreman.id },
    });
    const onRename = vi.fn((_name: string) => null);
    render(
      <StoryWorkspaceHeader
        teamKey={TEAM}
        workspaceId={foreman.id}
        naming={{ name: "Foreman", onRename }}
      />,
    );
    const name = within(screen.getByTestId("workspace-header")).getByTestId(
      "workspace-header-name",
    );
    expect(name.textContent).toBe("Foreman");
    fireEvent.doubleClick(name);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "Home" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("Home");
  });

  it("a locked group has no rename and no ×, and shows its lock badge", () => {
    const foreman = { id: "ws:foreman--home", kind: "named", cwd: "/docs" } as Workspace;
    useViewerStore.setState({
      workspaces: { [TEAM]: [foreman] },
      activeWorkspace: { [TEAM]: foreman.id },
    });
    const onRename = vi.fn((_name: string) => null);
    render(
      <StoryWorkspaceHeader
        teamKey={TEAM}
        workspaceId={foreman.id}
        naming={{ name: "Foreman", onRename, locked: true }}
      />,
    );
    const header = screen.getByTestId("workspace-header");
    expect(within(header).queryByRole("button", { name: "Close" })).toBeNull();
    expect(header.querySelector("[data-tile-lock-badge]")).not.toBeNull();
    fireEvent.doubleClick(within(header).getByTestId("workspace-header-name"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onRename).not.toHaveBeenCalled();
  });

  it("draws no header for the Foreman's workspace", () => {
    const root = { id: "root", kind: "root" } as Workspace;
    useViewerStore.setState({
      workspaces: { [TEAM]: [root] },
      activeWorkspace: { [TEAM]: "root" },
    });
    render(<StoryWorkspaceHeader teamKey={TEAM} workspaceId="root" />);
    expect(screen.queryByTestId("workspace-header")).toBeNull();
  });
});

describe("a workspace header as its tile's drag handle", () => {
  const FOLDER = { id: "generic:/scratch", kind: "generic", cwd: "/scratch" } as Workspace;
  const grip = (header: HTMLElement) =>
    within(header).queryByRole("img", { name: "Drag to move this group" });

  it("a story's header draws the grip; a press on it or the name drags, one on ⋯ does not", async () => {
    const onDragPress = vi.fn();
    render(
      <TooltipProvider>
        <WorkspaceHeader teamKey={TEAM} workspace={WS} storyId="431" onDragPress={onDragPress} />
      </TooltipProvider>,
    );
    await act(async () => {});
    const header = screen.getByTestId("workspace-header");
    fireEvent.pointerDown(grip(header)!, { button: 0 });
    fireEvent.pointerDown(within(header).getByTestId("workspace-header-name"), { button: 0 });
    expect(onDragPress).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(screen.getByTestId("workspace-header-more"), { button: 0 });
    expect(onDragPress).toHaveBeenCalledTimes(2);
  });

  it("a story's header without onDragPress draws no grip", async () => {
    await renderHeader();
    expect(grip(screen.getByTestId("workspace-header"))).toBeNull();
  });

  it("the plain group header drags from its grip, never from Close", () => {
    useViewerStore.setState({
      workspaces: { [TEAM]: [FOLDER] },
      activeWorkspace: { [TEAM]: FOLDER.id },
    });
    const onDragPress = vi.fn();
    render(
      <StoryWorkspaceHeader teamKey={TEAM} workspaceId={FOLDER.id} onDragPress={onDragPress} />,
    );
    const header = screen.getByTestId("workspace-header");
    fireEvent.pointerDown(grip(header)!, { button: 0 });
    fireEvent.pointerDown(within(header).getByRole("button", { name: "Close" }), { button: 0 });
    expect(onDragPress).toHaveBeenCalledOnce();
  });
});
