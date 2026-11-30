// SPDX-License-Identifier: MIT
/** The file nav's renames, moves and deletes follow an item a satellite holds. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import { closeItem, remapItem, resetRemapsForTests } from "./remap";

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
  resetRemapsForTests();
  remapTabPath.mockReset();
  closeTab.mockReset();
  remapCall.mockReset().mockResolvedValue({ status: "remapped" });
  closeCall.mockReset().mockResolvedValue(true);
  warns.mockClear();
});

afterEach(() => vi.useRealTimers());

describe("remapItem @P1", () => {
  it("a main-owned key remaps main's tab and makes no registry call", async () => {
    await remapItem(TEAM, OLD, NEW);
    expect(remapTabPath).toHaveBeenCalledWith(TEAM, OLD, NEW);
    expect(remapCall).not.toHaveBeenCalled();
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

  it("{moving}: once the owner map says main owns the key, main remaps it", async () => {
    own();
    remapCall.mockResolvedValueOnce({ status: "moving", retryMs: 10_000 });
    await remapItem(TEAM, OLD, NEW);
    expect(remapTabPath).toHaveBeenCalledTimes(1);
    applyOwnerMap({});
    await vi.waitFor(() => expect(remapTabPath).toHaveBeenCalledTimes(2));
    expect(remapCall).toHaveBeenCalledTimes(1);
    applyOwnerMap({});
    await Promise.resolve();
    expect(remapTabPath).toHaveBeenCalledTimes(2);
  });

  it("{moving}: once the key lands in a satellite, the registry is called again", async () => {
    own();
    remapCall.mockResolvedValueOnce({ status: "moving", retryMs: 10_000 });
    await remapItem(TEAM, OLD, NEW);
    own("pane-2");
    await vi.waitFor(() => expect(remapCall).toHaveBeenCalledTimes(2));
    expect(remapCall).toHaveBeenLastCalledWith(TEAM, OLD, NEW);
    expect(remapTabPath).toHaveBeenCalledTimes(1);
  });

  it("{moving}: a second {moving} keeps the pair until the owner map changes again", async () => {
    own();
    remapCall
      .mockResolvedValueOnce({ status: "moving", retryMs: 10_000 })
      .mockResolvedValueOnce({ status: "moving", retryMs: 10_000 });
    await remapItem(TEAM, OLD, NEW);
    own("pane-1");
    await vi.waitFor(() => expect(remapCall).toHaveBeenCalledTimes(2));
    applyOwnerMap({});
    await vi.waitFor(() => expect(remapTabPath).toHaveBeenCalledTimes(2));
  });

  it("{moving}: with no owner-map change the retry stops at retryMs and logs", async () => {
    vi.useFakeTimers();
    own();
    remapCall.mockResolvedValueOnce({ status: "moving", retryMs: 7_000 });
    await remapItem(TEAM, OLD, NEW);
    vi.advanceTimersByTime(6_999);
    expect(warns).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining(OLD));
    applyOwnerMap({});
    await Promise.resolve();
    expect(remapTabPath).toHaveBeenCalledTimes(1);
    expect(remapCall).toHaveBeenCalledTimes(1);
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

  it("a main-owned key closes main's tab and makes no registry call", async () => {
    await closeItem(TEAM, REPO, OLD);
    expect(closeTab).toHaveBeenCalledWith(TEAM, REPO, OLD);
    expect(closeCall).not.toHaveBeenCalled();
  });

  it("a failed close is logged", async () => {
    own();
    closeCall.mockRejectedValueOnce(new Error("refused"));
    await closeItem(TEAM, REPO, OLD);
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("refused"));
  });
});
