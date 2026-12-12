// SPDX-License-Identifier: MIT
/**
 * The cross-window tile move: one `window_move_tile` per move, a refusal that shows its text and
 * writes nothing, a plain conflict replayed once and a collided one never, and the window of a
 * target that already held the tile focused. The tile moves out of the tree that holds it: the
 * team's foreground, or the own tree of a workspace a slot area shows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  move: vi.fn(),
  focus: vi.fn(),
  check: vi.fn(),
  head: vi.fn(),
  reload: vi.fn(),
  toast: vi.fn(),
  close: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: mocks.toast } }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  windowMoveTile: mocks.move,
  windowFocus: mocks.focus,
  windowClose: mocks.close,
}));
vi.mock("./bring-body", () => ({ canMoveBodies: mocks.check }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  layoutHead: mocks.head,
  reloadLayout: mocks.reload,
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));

import { useViewerStore } from "@/shared/stores/viewer-store";

import { moveTileToWindow } from "./cross-window-move";

const TILE = { teamKey: "demo:team", id: "agent:demo:team/a1" };
const HEAD = { org: "demo", file: { owner: "group", id: "fg-src" }, rev: 4 };

describe("moveTileToWindow", () => {
  beforeEach(() => {
    for (const m of Object.values(mocks)) m.mockReset();
    mocks.check.mockResolvedValue([{ ok: true }]);
    mocks.head.mockResolvedValue(HEAD);
    mocks.reload.mockResolvedValue(undefined);
    mocks.focus.mockResolvedValue(undefined);
  });

  it("sends one window_move_tile for the tile to the target file", async () => {
    mocks.move.mockResolvedValue({ fromRev: 5, toRev: 9, alreadyThere: false });
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("moved");
    expect(mocks.move).toHaveBeenCalledTimes(1);
    expect(mocks.move).toHaveBeenCalledWith(
      expect.objectContaining({
        fromFile: HEAD.file,
        fromRev: 4,
        toFile: { owner: "group", id: "fg-dst" },
        leafId: TILE.id,
      }),
    );
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.focus).not.toHaveBeenCalled();
  });

  it("passes a drop's rev and zone", async () => {
    mocks.move.mockResolvedValue({ fromRev: 5, toRev: 9, alreadyThere: false });
    const zone = { targetWorkspaceId: "t9", axis: "row" as const, side: "after" as const };
    await moveTileToWindow(TILE, "w2", { fileId: "fg-dst", rev: 7, zone });
    expect(mocks.move).toHaveBeenCalledWith(expect.objectContaining({ toRev: 7, zone }));
  });

  it("shows a body refusal and writes nothing", async () => {
    mocks.check.mockResolvedValue([{ ok: false, reason: "dirty", text: "Save the file first" }]);
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("refused");
    expect(mocks.toast).toHaveBeenCalledWith("Save the file first");
    expect(mocks.move).not.toHaveBeenCalled();
  });

  it("shows the store's refusal text", async () => {
    mocks.move.mockResolvedValue({ refused: { reason: "otherRepo" } });
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("refused");
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it("replays a plain conflict once, then reports the tile changed", async () => {
    mocks.move.mockResolvedValue({ conflict: { file: "to", currentRevision: 8 } });
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst", rev: 7 })).toBe("stale");
    expect(mocks.move).toHaveBeenCalledTimes(2);
    expect(mocks.move.mock.calls[1]?.[0].toRev).toBeUndefined();
    expect(mocks.toast).toHaveBeenCalledTimes(1);
  });

  it("succeeds when the replay lands", async () => {
    mocks.move
      .mockResolvedValueOnce({ conflict: { file: "from", currentRevision: 5 } })
      .mockResolvedValueOnce({ fromRev: 6, toRev: 9, alreadyThere: false });
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("moved");
    expect(mocks.move).toHaveBeenCalledTimes(2);
  });

  it("never replays a collided conflict", async () => {
    mocks.move.mockResolvedValue({
      conflict: { file: "to", currentRevision: 8, collided: ["t1"] },
    });
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("stale");
    expect(mocks.move).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("changed while you moved"));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it("focuses the target window when it already held the tile", async () => {
    mocks.move.mockResolvedValue({ fromRev: 5, alreadyThere: true });
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("moved");
    expect(mocks.focus).toHaveBeenCalledWith("w2");
  });

  it("is refused with nothing sent when no layout head is read", async () => {
    mocks.head.mockResolvedValue(undefined);
    expect(await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" })).toBe("refused");
    expect(mocks.move).not.toHaveBeenCalled();
  });

  describe("its source", () => {
    const OWN = "demo:team|w1";

    beforeEach(() => {
      mocks.move.mockResolvedValue({ fromRev: 5, toRev: 9, alreadyThere: false });
      useViewerStore.setState({
        workspaces: {
          [TILE.teamKey]: [{ id: "w1", kind: "generic", cwd: "/w1", status: "ready" }],
        },
        workspaceTileLayout: {},
      } as never);
    });

    it("is the team's foreground while no slot area shows the tile", async () => {
      await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" });
      expect(mocks.head).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "foreground", teamKey: TILE.teamKey }),
      );
    });

    it("is the own tree of the workspace whose area shows it", async () => {
      useViewerStore.setState({
        workspaceTileLayout: {
          [OWN]: {
            kind: "split",
            axis: "row",
            children: [
              { kind: "leaf", id: "w1" },
              { kind: "leaf", id: TILE.id },
            ],
            sizes: [50, 50],
          },
        },
      } as never);
      await moveTileToWindow(TILE, "w2", { fileId: "fg-dst" });
      expect(mocks.head).toHaveBeenCalledWith({ kind: "workspace", workspaceKey: OWN });
    });
  });
});
