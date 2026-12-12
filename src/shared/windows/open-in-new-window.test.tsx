// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.tiles }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  windowOpen: vi.fn(async () => ({ opened: "pane-1" })),
  groupReveal: vi.fn(async () => {}),
  groupCommit: vi.fn(),
}));
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));

import { toast } from "sonner";

import { seedStrip, storyWs, TEAM } from "@/features/viewer/components/test-utils/open-work-strip";
import { layoutFileRef } from "@/shared/stores/layout-store-client";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { windowOpen } from "@/tauri/commands";

import { homeTarget, openInNewWindow, openResultText, openRows } from "./open-in-new-window";
import { satelliteContent } from "./satellite-root";
import type { WindowOpenResult } from "./window-slice";

function setTiles(on: boolean) {
  flag.tiles = on;
  useViewerStore.setState((s) => ({ terminalLayout: { ...s.terminalLayout, tiles: on } }));
}

async function homeRef() {
  const { org, file } = await layoutFileRef({ kind: "foreground", teamKey: TEAM, railKey: null });
  return [org, file.id] as const;
}

beforeEach(() => {
  vi.mocked(windowOpen).mockClear();
  vi.mocked(windowOpen).mockResolvedValue({ opened: "pane-1" });
  vi.mocked(toast.error).mockClear();
  setTiles(true);
  seedStrip([storyWs("1"), storyWs("2")]);
  useViewerStore.setState({ trayMode: {}, selectedEpicDirName: {} });
});

describe("the palette's rows", () => {
  it("offer the team's Home only", () => {
    expect(openRows()).toEqual([{ railKey: null, name: "Home" }]);
  });

  it("open the team's Home once", async () => {
    await openInNewWindow(homeTarget(TEAM));
    const [org, id] = await homeRef();
    expect(windowOpen).toHaveBeenCalledWith(org, id, "Home");
    expect(windowOpen).toHaveBeenCalledTimes(1);
  });
});

describe("what an answer shows", () => {
  const tile = { kind: "tile", team: "acme:delivery", id: "ws/notes.md" };
  const layout = { kind: "layout", team: "acme", id: "fg-1" };
  const couldnt = "Morning triage couldn’t open in a new window";
  const rows: [string, WindowOpenResult, string | null][] = [
    [
      "dirty",
      { refused: { key: tile, reason: "dirty" } },
      "notes.md has an unsaved edit; finish or discard it first",
    ],
    [
      "dirty from the hand-off",
      { refused: { key: layout, reason: "dirty" } },
      "Morning triage has an unsaved edit; finish or discard it first",
    ],
    ["moving", { refused: { key: tile, reason: "moving" } }, "notes.md is already moving"],
    ["no_ack", { refused: { key: tile, reason: "no_ack" } }, couldnt],
    ["window_failed", { refused: { reason: "window_failed" } }, couldnt],
    [
      "a reason with its own text",
      { refused: { key: tile, reason: "other_machine", text: "notes.md runs on studio" } },
      "notes.md runs on studio",
    ],
    ["timedOut timeout", { timedOut: { reason: "timeout" } }, couldnt],
    ["timedOut no_ack", { timedOut: { reason: "no_ack" } }, couldnt],
    ["notFound", "notFound", couldnt],
    ["repoNotAttached", "repoNotAttached", couldnt],
    ["opened", { opened: "pane-1" }, null],
    ["focused", { focused: "pane-2" }, null],
    ["pending", { pending: "pane-3" }, null],
    ["aborted", { aborted: { reason: "quit" } }, null],
    ["frozen", "frozen", null],
    ["flagOff", "flagOff", null],
  ];

  it.each(rows)("%s", async (_, result, text) => {
    expect(openResultText(result, "Morning triage")).toBe(text);
    vi.mocked(windowOpen).mockResolvedValue(result);
    await openInNewWindow({ teamKey: TEAM, railKey: null, name: "Morning triage" });
    expect(windowOpen).toHaveBeenCalledTimes(1);
    if (text === null) expect(toast.error).not.toHaveBeenCalled();
    else expect(vi.mocked(toast.error).mock.calls).toEqual([[text]]);
  });

  it("a failed call shows the couldn't open text once", async () => {
    vi.mocked(windowOpen).mockRejectedValue(new Error("ipc"));
    expect(await openInNewWindow(homeTarget(TEAM))).toBeNull();
    expect(vi.mocked(toast.error).mock.calls).toEqual([["Home couldn’t open in a new window"]]);
  });

  it("asks nothing with tiles off", async () => {
    flag.tiles = false;
    expect(await openInNewWindow(homeTarget(TEAM))).toBeNull();
    expect(windowOpen).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

it("a pending window shows the group's name, not its file id", () => {
  const key = { kind: "layout", team: "acme", id: "fg-1" };
  const pending = (name?: string) =>
    satelliteContent(
      {
        label: "pane-1",
        layoutRef: null,
        items: [],
        pending: true,
        incoming: { key, fromNumber: 1, name },
      },
      undefined,
    );
  expect(pending("Morning triage")).toEqual({
    state: "pending",
    caption: { name: "Morning triage", sourceWindowN: 1 },
  });
  expect(pending()).toMatchObject({ caption: { name: "fg-1" } });
});
