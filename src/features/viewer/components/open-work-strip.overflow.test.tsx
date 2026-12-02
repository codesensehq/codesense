// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen, within } from "@/test-utils";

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

import { OpenWorkStrip } from "./open-work-strip";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  TEAM,
  chipNames,
  resetStrip,
  seedStrip,
  shellWs,
  storyWs,
  stripSequence,
} from "./test-utils/open-work-strip";

beforeEach(resetStrip);

/** Eleven items: nine stories, then a story and a scratch past ⌘9. */
const ELEVEN = [...Array.from({ length: 10 }, (_, i) => storyWs(String(i + 1))), shellWs("eleven")];

describe("more than nine numbered items", () => {
  it("shows nine numbers and +2, before the CLI chip", () => {
    seedStrip(ELEVEN);
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toHaveLength(9);
    expect(chipNames()[8]).toBe("9, ⌘9");
    expect(stripSequence().slice(-2)).toEqual(["more:+2", "cli:CLI"]);
  });

  it("names one folded item in the singular", () => {
    seedStrip(ELEVEN.slice(0, 10));
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(screen.getByRole("button", { name: "1 more open item" })).toHaveTextContent("+1");
  });

  it("+2 is a menu button whose rows carry the story or shell icon, and Esc closes it", async () => {
    seedStrip(ELEVEN);
    render(<OpenWorkStrip teamKey={TEAM} />);
    const more = screen.getByRole("button", { name: "2 more open items" });
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    // The menu mounts on open only.
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(more, { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const rows = within(menu).getAllByRole("menuitem");
    expect(rows.map((row) => row.textContent)).toEqual(["10", "eleven"]);
    expect(
      rows.map((row) => row.querySelector("[data-strip-icon]")?.getAttribute("data-strip-icon")),
    ).toEqual(["story", "shell"]);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("a row shows its item", async () => {
    seedStrip(ELEVEN);
    render(<OpenWorkStrip teamKey={TEAM} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "2 more open items" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /eleven/ }));
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("generic:/scratch/eleven");
  });
});
