// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { render, screen, waitFor } from "@/test-utils";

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
import { resetStripSlotsForTests } from "../stores/strip-slots-store";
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

const A = shellWs("a");
const B = shellWs("b");
const C = shellWs("c");
const D = shellWs("d");
const setOpen = (...open: ReturnType<typeof shellWs>[]) =>
  useViewerStore.setState((s) => ({ workspaces: { ...s.workspaces, [TEAM]: open } }));

describe("the strip's slots stay put while the window is open", () => {
  it("closing ⌘2 leaves ⌘3 the same item and its slot empty", async () => {
    seedStrip([A, B, C]);
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    setOpen(A, C);
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    expect(stripSequence()).toEqual(["chip:a", "empty:2", "chip:c", "cli:CLI"]);
    expect(chipNames()).toEqual(["a, ⌘1", "c, ⌘3"]);
    await waitFor(() => expect(useViewerStore.getState().trayOrderByTeam[TEAM]?.[2]).toBe(C.id));
  });

  it("an empty slot reads ⌘‹n› empty, is named Slot ‹n›, empty, and takes no focus", () => {
    seedStrip([A, B, C]);
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    setOpen(A, C);
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    const empty = document.querySelector('[data-strip-item="empty"]') as HTMLElement;
    expect(empty).toHaveTextContent("⌘2 empty");
    expect(screen.getByText("Slot 2, empty")).toBeInTheDocument();
    expect(empty.closest("button")).toBeNull();
    expect(empty.querySelector("button, [tabindex]")).toBeNull();
  });

  it("the next item opened takes the empty slot", () => {
    seedStrip([A, B, C]);
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    setOpen(A, C);
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    setOpen(A, C, D);
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toEqual(["a, ⌘1", "d, ⌘2", "c, ⌘3"]);
  });

  it("a reopened window numbers from 1", () => {
    seedStrip([A, B, C]);
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    setOpen(A, C);
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    view.unmount();
    resetStripSlotsForTests();
    render(<OpenWorkStrip teamKey={TEAM} />);
    expect(chipNames()).toEqual(["a, ⌘1", "c, ⌘2"]);
  });

  it("⌘N opens slot N, and an empty slot's key opens nothing", async () => {
    seedStrip([storyWs("1"), storyWs("2"), storyWs("3")]);
    const view = render(<OpenWorkStrip teamKey={TEAM} />);
    setOpen(storyWs("1"), storyWs("3"));
    view.rerender(<OpenWorkStrip teamKey={TEAM} />);
    await waitFor(() =>
      expect(useViewerStore.getState().trayOrderByTeam[TEAM]).toEqual([
        "story:1",
        undefined,
        "story:3",
      ]),
    );
    const store = useViewerStore.getState();
    expect(store.jumpToTrayIndex(TEAM, 1)).toBe(false);
    expect(store.jumpToTrayIndex(TEAM, 2)).toBe(true);
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("story:3");
  });
});
