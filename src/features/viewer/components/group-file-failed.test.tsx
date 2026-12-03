// SPDX-License-Identifier: MIT
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  groupReveal: vi.fn(async () => {}),
  groupCommit: vi.fn(),
}));
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));

import { layoutFileRef } from "@/shared/stores/layout-store-client";
import {
  resetUnreadableGroupFilesForTests,
  setUnreadableGroupFiles,
} from "@/shared/stores/unreadable-group-files";
import { selectForegroundTileRoot, useViewerStore } from "@/shared/stores/viewer-store";
import { groupCommit, groupReveal } from "@/tauri/commands";

import { shownGroupId, switchToGroup, switchToGroupKey } from "../lib/group-menu";
import { customRailKey } from "../lib/workspace-groups";
import { GroupMenuButton } from "./group-menu-button";
import { TEAM, seedStrip, storyWs } from "./test-utils/open-work-strip";

const GROUPS = [
  { id: "triage", name: "Morning triage", workspaceIds: [] },
  { id: "broken", name: "Release watch", workspaceIds: [] },
];

async function brokenFile() {
  const { org, file } = await layoutFileRef({
    kind: "foreground",
    teamKey: TEAM,
    railKey: customRailKey("broken"),
  });
  return { org, id: file.id };
}

/** The tiles the arrangement shows, each committing through its own Profiler. */
function Arrangement({ commits }: { commits: string[] }) {
  const root = useViewerStore((s) => selectForegroundTileRoot(s, TEAM));
  return (
    <Profiler id="arrangement" onRender={(id) => commits.push(id)}>
      <div data-testid="arrangement">{root ? JSON.stringify(root) : "none"}</div>
    </Profiler>
  );
}

async function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Group menu/ }), { key: "Enter" });
  return screen.findByRole("menu");
}

beforeEach(async () => {
  vi.mocked(groupReveal).mockClear();
  vi.mocked(groupCommit).mockClear();
  resetUnreadableGroupFilesForTests();
  seedStrip([storyWs("1"), storyWs("2")], { groups: GROUPS });
  const { org, id } = await brokenFile();
  setUnreadableGroupFiles(org, [
    { id, unreadable: "can't be read" },
    { id: "fg-ok", rev: 3 },
  ]);
});

describe("a group whose file can't be read", () => {
  it("is listed as can't be read, with Open file its one action", async () => {
    render(<GroupMenuButton teamKey={TEAM} />);
    const menu = await openMenu();
    const row = await within(menu).findByRole("group", { name: "Release watch, can't be read" });
    expect(row).toHaveTextContent("Release watch");
    expect(row).toHaveTextContent("can't be read");
    const actions = within(row).getAllByRole("menuitem");
    expect(actions.map((a) => a.textContent)).toEqual(["Open file"]);
    // The readable group stays a plain row.
    expect(within(menu).getByRole("menuitemradio", { name: /Morning triage/ })).toBeVisible();
    expect(within(menu).queryByRole("menuitemradio", { name: /Release watch/ })).toBeNull();
  });

  it("Open file reveals that one file and writes nothing", async () => {
    render(<GroupMenuButton teamKey={TEAM} />);
    const menu = await openMenu();
    const row = await within(menu).findByRole("group", { name: "Release watch, can't be read" });
    fireEvent.click(within(row).getByRole("menuitem", { name: "Open file" }));
    const { org, id } = await brokenFile();
    await waitFor(() => expect(groupReveal).toHaveBeenCalledWith(org, id));
    expect(groupReveal).toHaveBeenCalledTimes(1);
    expect(groupCommit).not.toHaveBeenCalled();
  });

  it("choosing it, by switch or ⌃⌘2, keeps the arrangement: its tiles commit 0 times", async () => {
    const commits: string[] = [];
    render(
      <>
        <GroupMenuButton teamKey={TEAM} />
        <Arrangement commits={commits} />
      </>,
    );
    await openMenu();
    const before = screen.getByTestId("arrangement").textContent;
    commits.length = 0;
    await act(async () => {
      expect(await switchToGroup(TEAM, "broken")).toBe(false);
      expect(await switchToGroupKey(TEAM, 2)).toBe(false);
    });
    expect(shownGroupId(TEAM)).toBeNull();
    expect(screen.getByTestId("arrangement").textContent).toBe(before);
    expect(commits).toHaveLength(0);
    expect(groupCommit).not.toHaveBeenCalled();
  });

  it("a readable group still switches", async () => {
    expect(await switchToGroup(TEAM, "triage")).toBe(true);
    expect(shownGroupId(TEAM)).toBe("triage");
  });
});
