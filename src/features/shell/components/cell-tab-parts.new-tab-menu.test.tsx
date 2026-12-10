// SPDX-License-Identifier: MIT
/**
 * A tile's + New tab menu from `newTabMenuOf`: a tile in a workspace's tree is that workspace's,
 * so its menu has Party (dimmed with a reason while no agent has joined); a tile with no
 * workspace scope has none.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";

const party = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/viewer/lib/open-party-tab", () => ({ openPartyChat: party.open }));
const shell = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/viewer/lib/terminal-tab-keys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/terminal-tab-keys")>()),
  newTerminalTab: shell.open,
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { newTabMenuOf } from "./cell-tab-parts";

const TEAM = "acme:default";
const WS = { id: "ws-a", kind: "named", status: "ready" } as never;

beforeEach(() => {
  party.open.mockClear();
  shell.open.mockClear();
  useViewerStore.setState({
    workspaces: { [TEAM]: [WS] } as never,
    activeWorkspace: { [TEAM]: "ws-a" } as never,
  });
});

const rows = () =>
  [...document.querySelectorAll("[data-new-tab-row]")].map((r) =>
    r.getAttribute("data-new-tab-row"),
  );

describe("newTabMenuOf", () => {
  it("adds Party for a tile in a workspace's tree, dimmed with a reason while no agent joined", () => {
    useInboxSessionsStore.setState({ sessions: [] });
    render(<>{newTabMenuOf(TEAM, "c1", () => {}, workspaceKey(TEAM, WS))}</>);
    expect(rows()).toEqual([
      "Terminal",
      "Party",
      "Inbox",
      "Notes",
      "Agents",
      "Settings",
      "Machines",
      "Docs",
    ]);
    const row = screen.getByRole("button", { name: /^Party/ });
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveAttribute("title", expect.stringContaining("No agent has joined"));
    fireEvent.click(row);
    expect(party.open).not.toHaveBeenCalled();
  });

  it("opens the workspace's party chat from the row once sessions load", () => {
    useInboxSessionsStore.setState({ sessions: null });
    render(<>{newTabMenuOf(TEAM, "c1", () => {}, workspaceKey(TEAM, WS))}</>);
    const row = screen.getByRole("button", { name: /^Party/ });
    expect(row).not.toHaveAttribute("aria-disabled");
    fireEvent.click(row);
    expect(party.open).toHaveBeenCalledWith(
      workspaceKey(TEAM, WS),
      expect.objectContaining({ id: "ws-a" }),
    );
  });

  it("starts a terminal in the workspace from a workspace tree's Terminal row", () => {
    useInboxSessionsStore.setState({ sessions: [] });
    render(<>{newTabMenuOf(TEAM, "c1", () => {}, workspaceKey(TEAM, WS))}</>);
    fireEvent.click(screen.getByRole("button", { name: /^Terminal/ }));
    expect(shell.open).toHaveBeenCalledWith(TEAM, "ws-a");
  });

  it("leaves a main tile with no workspace scope as it was: no Party", () => {
    useInboxSessionsStore.setState({ sessions: [] });
    render(<>{newTabMenuOf(TEAM, "c1", () => {})}</>);
    expect(rows()).not.toContain("Party");
    expect(rows().slice(0, 2)).toEqual(["Agent…", "Terminal"]);
  });
});
