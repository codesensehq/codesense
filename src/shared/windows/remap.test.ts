// SPDX-License-Identifier: MIT
/** The file nav's renames, moves and deletes follow an item a satellite holds. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const remapTabPath = vi.fn();
const closeTab = vi.fn();

vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: { getState: () => ({ remapTabPath, closeTab }) },
}));

vi.mock("@/tauri/commands", () => ({
  windowGetSlice: vi.fn(),
  windowRemapItem: vi.fn(),
  windowCloseItem: vi.fn(),
}));

import * as commands from "@/tauri/commands";
import { logger } from "@/shared/lib/logger";

import { canonicalItemKey, itemKeyForTab } from "./item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "./owner-map";
import { closeItem, remapItem } from "./remap";

const remapCall = commands.windowRemapItem as ReturnType<typeof vi.fn>;
const closeCall = commands.windowCloseItem as ReturnType<typeof vi.fn>;
const warns = vi.spyOn(logger, "warn").mockImplementation(() => {});

const TEAM = "acme:docs";
const REPO = "acme/docs";
const OLD = "/acme/docs/content/a.md";
const NEW = "/acme/docs/content/b.md";
const OLD_KEY = itemKeyForTab(TEAM, { path: OLD });

const own = (label = "pane-1") => applyOwnerMap({ [canonicalItemKey(OLD_KEY)]: label });

beforeEach(() => {
  resetOwnerMapForTests();
  remapTabPath.mockReset();
  closeTab.mockReset();
  remapCall.mockReset().mockResolvedValue({ status: "remapped" });
  closeCall.mockReset().mockResolvedValue(true);
  warns.mockClear();
});

describe("remapItem @P1", () => {
  it("a main-owned key remaps main's tab, then asks the registry for a move carrying it", async () => {
    remapCall.mockResolvedValueOnce({ status: "notHeld" });
    await remapItem(TEAM, OLD, NEW);
    expect(remapTabPath).toHaveBeenCalledWith(TEAM, OLD, NEW);
    expect(remapCall).toHaveBeenCalledTimes(1);
    expect(remapCall).toHaveBeenCalledWith(TEAM, OLD, NEW);
  });

  it("a satellite-owned key calls the registry once, after main's own remap", async () => {
    own();
    await remapItem(TEAM, OLD, NEW);
    expect(remapTabPath).toHaveBeenCalledWith(TEAM, OLD, NEW);
    expect(remapCall).toHaveBeenCalledTimes(1);
    expect(remapCall).toHaveBeenCalledWith(TEAM, OLD, NEW);
    expect(remapTabPath.mock.invocationCallOrder[0]).toBeLessThan(
      remapCall.mock.invocationCallOrder[0],
    );
  });

  it("a failed registry call is logged", async () => {
    own();
    remapCall.mockRejectedValueOnce(new Error("write failed"));
    await remapItem(TEAM, OLD, NEW);
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("write failed"));
  });
});

describe("closeItem @P1", () => {
  it("deleting or moving out a satellite item closes it in its window too", async () => {
    own();
    await closeItem(TEAM, REPO, OLD);
    expect(closeTab).toHaveBeenCalledWith(TEAM, REPO, OLD);
    expect(closeCall).toHaveBeenCalledTimes(1);
    expect(closeCall).toHaveBeenCalledWith(OLD_KEY);
  });

  it("a main-owned key closes main's tab, then asks the registry for a move carrying it", async () => {
    closeCall.mockResolvedValueOnce(false);
    await closeItem(TEAM, REPO, OLD);
    expect(closeTab).toHaveBeenCalledWith(TEAM, REPO, OLD);
    expect(closeCall).toHaveBeenCalledTimes(1);
    expect(closeCall).toHaveBeenCalledWith(OLD_KEY);
  });

  it("a failed close is logged", async () => {
    own();
    closeCall.mockRejectedValueOnce(new Error("refused"));
    await closeItem(TEAM, REPO, OLD);
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("refused"));
  });
});
