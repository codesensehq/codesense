// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

// The strip's world: every strip test file mocks these the same way, from `strip`'s state.
vi.mock("@/shared/lib/tiles-enabled", async () => {
  const { strip } = await import("./open-work-strip.test-state");
  return { tilesEnabled: async () => strip.tiles };
});
vi.mock("@/tauri/commands", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("@/tauri/commands")>()),
    readFile: async (path: string) => strip.stories[path] ?? "",
  };
});
vi.mock("../hooks/use-waiting-set", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../hooks/use-waiting-set")>()),
    useWaitingItems: () => strip.needs,
  };
});
vi.mock("../hooks/use-workspace-crews", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../hooks/use-workspace-crews")>()),
    useWorkspaceCrews: () => strip.crews,
  };
});
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("../lib/terminal-close", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../lib/terminal-close")>()),
    hideWorkspace: strip.hide,
  };
});
vi.mock("../lib/story-workspace-app", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../lib/story-workspace-app")>()),
    closeAndKeepInApp: strip.closeAndKeep,
  };
});
vi.mock("../lib/focus-cascade", async (original) => {
  const { strip } = await import("./open-work-strip.test-state");
  return {
    ...(await original<typeof import("../lib/focus-cascade")>()),
    revealOrToggleTerminal: strip.toggleTerminal,
  };
});

/** How often each chip read its label: once per render of that chip. */
const labelReads = vi.hoisted(() => new Map<string, number>());
vi.mock("./workspace-pill", async (original) => {
  const real = await original<typeof import("./workspace-pill")>();
  return {
    ...real,
    usePillLabel: (ws: Parameters<typeof real.usePillLabel>[0]) => {
      labelReads.set(ws.id, (labelReads.get(ws.id) ?? 0) + 1);
      return real.usePillLabel(ws);
    },
  };
});

/** How often each group chip drew (one key read per render), and the group switches asked. */
const groupDraws = vi.hoisted(() => ({ count: 0 }));
const switchToGroup = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./group-menu-button", async (original) => {
  const real = await original<typeof import("./group-menu-button")>();
  return {
    ...real,
    useGroupKeyText: (n: number | null) => {
      groupDraws.count++;
      return real.useGroupKeyText(n);
    },
  };
});
vi.mock("../lib/group-menu", async (original) => ({
  ...(await original<typeof import("../lib/group-menu")>()),
  switchToGroup,
}));

import type { PillCrew } from "../hooks/use-workspace-crews";
import { OpenWorkStrip } from "./open-work-strip";
import {
  FIXTURE_GROUPS,
  FIXTURE_STORIES,
  TEAM,
  chipNames,
  resetStrip,
  seedStrip,
  shellWs,
  storyWs,
  strip,
  stripSequence,
} from "./test-utils/open-work-strip";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { workspaceKey } from "@/shared/lib/workspace-key";

beforeEach(resetStrip);

/** The 14:02 fixture's window: its two stories open, then a scratch, and its groups. */
function seedFixture() {
  seedStrip([...FIXTURE_STORIES.map(storyWs), shellWs("notes")], { groups: FIXTURE_GROUPS });
}

describe("the open-work strip on the 14:02 fixture", () => {
  it("shows the numbered items in open order, then the groups by name", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(stripSequence()).toEqual(["chip:431", "chip:418", "chip:notes", "group:Morning triage"]);
    expect(screen.getByRole("navigation", { name: "Open work" })).toBeInTheDocument();
  });

  it("numbers each story and scratch with its ⌘ key, and names it with its key and mark", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toEqual(["431, ⌘1, needs you", "418, ⌘2, needs you", "notes, ⌘3"]);
    const hints = Array.from(document.querySelectorAll("[data-strip-key]")).map(
      (el) => el.textContent,
    );
    expect(hints).toEqual(["⌘1", "⌘2", "⌘3"]);
  });

  it("shows every group chip with its whole name, from the group store", () => {
    seedStrip([storyWs("431")], {
      groups: [
        ...FIXTURE_GROUPS,
        { id: "g9", name: "A group with a rather long display name", workspaceIds: [] },
      ],
    });
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(screen.getByRole("button", { name: "Morning triage, ⌃⌘1" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^A group with a rather long display name, ⌃⌘\d$/ }),
    ).toHaveTextContent("A group with a rather long display name");
  });

  it("a satellite strip holds its one workspace, selected, with no CLI chip", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} satellite />);
    expect(stripSequence()).toEqual(["chip:431"]);
    expect(screen.getByRole("button", { name: /^431/ })).toHaveAttribute("aria-current", "page");
  });

  it("points ⌘1…9 at the numbered items", async () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    await waitFor(() =>
      expect(useViewerStore.getState().trayOrderByTeam[TEAM]).toEqual([
        "story:431",
        "story:418",
        "generic:/scratch/notes",
      ]),
    );
  });
});

describe("the strip's marks", () => {
  const crew = (mark: PillCrew["mark"], counts: PillCrew["counts"]) =>
    ({ mark, counts }) as PillCrew;

  it("reads needs-you from the set narrowed to the item: a change elsewhere marks nothing", () => {
    seedFixture();
    strip.needs = strip.needs.filter((item) => item.session !== "tab-story-418");
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toEqual(["431, ⌘1, needs you", "418, ⌘2", "notes, ⌘3"]);
  });

  it("says busy in a word, never by colour alone", () => {
    seedStrip([shellWs("notes")]);
    strip.crews = new Map([["generic:/scratch/notes", crew("tool", { tool: 1 })]]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toEqual(["notes, ⌘1, busy"]);
    expect(screen.getByText("busy")).toBeInTheDocument();
  });

  it("says busy while any agent works, though another's waiting or error tops the roll-up", () => {
    seedStrip([shellWs("a"), shellWs("b"), shellWs("c")]);
    strip.crews = new Map([
      ["generic:/scratch/a", crew("question", { question: 1, thinking: 1 })],
      ["generic:/scratch/b", crew("error", { error: 1, tool: 2 })],
      ["generic:/scratch/c", crew("question", { question: 1, ready: 1 })],
    ]);
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toEqual(["a, ⌘1, busy", "b, ⌘2, busy", "c, ⌘3"]);
  });

  it("marks the chip the right slot shows with a static Right, named in its label", () => {
    seedFixture();
    const ws = useViewerStore.getState().workspaces[TEAM]!.find((w) => w.id === "story:418")!;
    useSlotAreas.setState({ bindings: { [RIGHT_AREA]: workspaceKey(TEAM, ws) } });
    try {
      render(<OpenWorkStrip teamKey={TEAM} />);
      expect(chipNames()).toEqual([
        "431, ⌘1, needs you",
        "418, shown in the right slot, ⌘2, needs you",
        "notes, ⌘3",
      ]);
      const marks = document.querySelectorAll("[data-strip-mark='right']");
      expect(marks).toHaveLength(1);
      expect(marks[0]).toHaveTextContent("Right");
      expect(marks[0]).toHaveAttribute("title", "Shown in the right slot.");
      expect(marks[0]!.closest("button")).not.toBeNull();
    } finally {
      useSlotAreas.setState({ bindings: {} });
    }
  });

  it("re-renders only the chip whose mark changed", () => {
    seedFixture();
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    const before = new Map(labelReads);
    const nodes = Array.from(document.querySelectorAll("[data-strip-chip]"));
    // The item about 418 leaves the set: only 418's chip draws again.
    strip.needs = strip.needs.filter((item) => item.session !== "tab-story-418");
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    const drawn = (id: string) => (labelReads.get(id) ?? 0) - (before.get(id) ?? 0);
    expect([drawn("story:431"), drawn("story:418"), drawn("generic:/scratch/notes")]).toEqual([
      0, 1, 0,
    ]);
    expect(Array.from(document.querySelectorAll("[data-strip-chip]"))).toEqual(nodes);
  });
});

describe("the strip's group chips and key hints", () => {
  it("a group chip draws no more when another item opens, and shows its own group", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    const before = groupDraws.count;
    act(() =>
      useViewerStore.setState((s) => ({
        workspaces: { [TEAM]: [...s.workspaces[TEAM], shellWs("other")] },
      })),
    );
    expect(chipNames()).toContain("other, ⌘4");
    expect(groupDraws.count).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: /^Morning triage/ }));
    expect(switchToGroup).toHaveBeenCalledWith(TEAM, FIXTURE_GROUPS[0].id);
  });

  it("puts each chip's key hint before its name", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    for (const chip of document.querySelectorAll("[data-strip-chip]")) {
      expect(chip.firstElementChild?.hasAttribute("data-strip-key")).toBe(true);
      expect(chip.children[1]?.textContent).toBe(chip.getAttribute("aria-label")?.split(",")[0]);
    }
  });
});

describe("the strip from the keyboard", () => {
  it("chips are buttons in tab order and the showing item is the current page", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    const chips = screen.getAllByRole("button").filter((el) => el.hasAttribute("data-strip-chip"));
    expect(chips.map((el) => el.getAttribute("aria-current"))).toEqual(["page", null, null]);
    for (const el of chips) expect(el.tabIndex).toBe(0);
  });

  it("clicking a chip shows its item", () => {
    seedFixture();
    render(<OpenWorkStrip teamKey={TEAM} />);
    fireEvent.click(screen.getByRole("button", { name: /^418/ }));
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("story:418");
  });
});
