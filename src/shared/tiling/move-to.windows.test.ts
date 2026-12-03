// SPDX-License-Identifier: MIT
/**
 * The Window ‹n›: ‹title› rows of a tile's Move to ▸: read from `window_move_targets` for the
 * tile's context repo. Only the command and the flag read are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";

const backend = vi.hoisted(() => ({
  tiles: true,
  targets: vi.fn(),
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  getTilesEnabled: vi.fn(async () => backend.tiles),
  windowMoveTargets: backend.targets,
}));

import { windowMoveRowsOf } from "@/features/viewer/lib/tile-menu-moves";

const row = (number: number, title: string, shows: string, repo = "demo") => ({
  label: `w${number}`,
  kind: "satellite" as const,
  title,
  number,
  repo,
  shows,
});

describe("window rows of Move to ▸", () => {
  beforeEach(() => {
    backend.tiles = true;
    backend.targets.mockReset();
    resetTilesEnabledForTests();
  });

  it("lists each target by its number and title, with the file it shows", async () => {
    backend.targets.mockResolvedValue([row(2, "Docs", "demo:fg-a"), row(3, "API", "demo:fg-b")]);
    expect(await windowMoveRowsOf("demo:team")).toEqual([
      { label: "Window 2: Docs", windowLabel: "w2", fileId: "fg-a" },
      { label: "Window 3: API", windowLabel: "w3", fileId: "fg-b" },
    ]);
    expect(backend.targets).toHaveBeenCalledWith("demo");
  });

  it("leaves out a row that shows another repo's layout", async () => {
    backend.targets.mockResolvedValue([row(2, "Docs", "other:fg-a")]);
    expect(await windowMoveRowsOf("demo:team")).toEqual([]);
  });

  it("keeps a window's number after another window closes", async () => {
    backend.targets.mockResolvedValue([row(3, "API", "demo:fg-b")]);
    expect((await windowMoveRowsOf("demo:team")).map((r) => r.label)).toEqual(["Window 3: API"]);
  });

  it("has no rows, and asks for none, with the flag off", async () => {
    backend.tiles = false;
    expect(await windowMoveRowsOf("demo:team")).toEqual([]);
    expect(backend.targets).not.toHaveBeenCalled();
  });
});
