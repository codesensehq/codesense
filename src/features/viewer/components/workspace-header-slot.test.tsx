// SPDX-License-Identifier: MIT
/**
 * The header ⋯'s "not in this workspace" row: the story's running agents with no tile here, from
 * any team, and Show opens them as background tabs, focus staying on the tile it was on. With
 * no tile that takes tabs the first shows where its session is; with every tile full the status
 * line says so.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const tiles = vi.hoisted(() => ({
  open: new Set<string>(),
  opened: [] as string[],
  focused: "doc:acme:delivery/notes.md" as string | null,
  reshown: [] as string[],
  // What opening a key in the tiles does.
  result: "opened" as "opened" | "held" | "full" | "off",
}));
const sessions = vi.hoisted(() => ({ shown: [] as string[] }));
vi.mock("@/features/inbox/actions", () => ({
  goToSession: async (handle: string) => {
    sessions.shown.push(handle);
    return true;
  },
}));
vi.mock("../lib/tile-key-actions", async (original) => {
  const actual = await original<typeof import("../lib/tile-key-actions")>();
  return {
    ...actual,
    isKeyInTiles: (_team: string, key: string) => tiles.open.has(key),
    tryOpenKeyInTiles: (_team: string, key: string) => {
      // "off" is the real open's answer here: no tile takes a tab (workspaces only, or none).
      if (tiles.result === "off") return actual.tryOpenKeyInTiles(_team, key);
      if (tiles.result !== "opened") return tiles.result;
      tiles.opened.push(key);
      tiles.open.add(key);
      return "opened";
    },
    focusedTileOf: () => tiles.focused,
    tileLayoutOf: () => ({ tree: null, cells: new Map() }),
    openKeyInTiles: (_team: string, key: string) => {
      tiles.reshown.push(key);
      return true;
    },
  };
});

import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { SessionListRow } from "@/tauri/commands";
import userEvent from "@testing-library/user-event";
import { render, screen } from "@/test-utils";

import { AbsentAgentsItem } from "./workspace-header-slot";

const TEAM = "acme:delivery";
const row = (handle: string, story: string, state = "running"): SessionListRow =>
  ({
    sessionId: `s-${handle}`,
    handle,
    displayName: handle,
    state,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    story,
  }) as SessionListRow;

const LEAD = row("_worker/acme/delivery/lead", "431");
const DEV = row("_worker/acme/delivery/dev", "431");
// Another team's agent on the same story counts the same.
const DESIGN = row("_worker/acme/design/critic", "431");
const ENDED = row("_worker/acme/delivery/old", "431", "exited");
const OTHER = row("_worker/acme/delivery/other", "512");

function renderRow() {
  return render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <AbsentAgentsItem teamKey={TEAM} storyId="431" />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
}

beforeEach(() => {
  tiles.open = new Set(["agent:acme:delivery/lead"]);
  tiles.opened = [];
  tiles.reshown = [];
  tiles.focused = "doc:acme:delivery/notes.md";
  tiles.result = "opened";
  sessions.shown = [];
  useInboxSessionsStore.setState({ sessions: [LEAD, DEV, DESIGN, ENDED, OTHER] });
});

describe("the ⋯ row for agents not in this workspace", () => {
  it("counts the story's running agents with no tile, other teams' too", () => {
    renderRow();
    expect(
      screen.getByRole("menuitem", {
        name: "2 agents of this story aren't in this workspace · Show",
      }),
    ).toBeInTheDocument();
  });

  it('says "1 agent … isn\'t" for one', () => {
    tiles.open.add("agent:acme:design/critic");
    renderRow();
    expect(
      screen.getByRole("menuitem", {
        name: "1 agent of this story isn't in this workspace · Show",
      }),
    ).toBeInTheDocument();
  });

  it("is absent when every running agent has a tile", () => {
    tiles.open = new Set([
      "agent:acme:delivery/lead",
      "agent:acme:delivery/dev",
      "agent:acme:design/critic",
    ]);
    renderRow();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("Show opens them as background tabs and keeps focus on the tile it was on", async () => {
    renderRow();
    await userEvent.click(screen.getByRole("menuitem", { name: /· Show$/ }));
    expect(tiles.opened).toEqual(["agent:acme:delivery/dev", "agent:acme:design/critic"]);
    expect(tiles.reshown).toEqual(["doc:acme:delivery/notes.md"]);
  });

  it("with no tile that takes tabs, shows the first agent where its session is", async () => {
    tiles.result = "off";
    renderRow();
    await userEvent.click(screen.getByRole("menuitem", { name: /· Show$/ }));
    expect(tiles.opened).toEqual([]);
    expect(sessions.shown).toEqual(["_worker/acme/delivery/dev"]);
  });

  it("with every tile full, says so on the status line through the tiles' own open", async () => {
    tiles.result = "full";
    renderRow();
    await userEvent.click(screen.getByRole("menuitem", { name: /· Show$/ }));
    expect(tiles.reshown).toEqual(["doc:acme:delivery/notes.md", "agent:acme:delivery/dev"]);
    expect(sessions.shown).toEqual([]);
  });
});
