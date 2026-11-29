// SPDX-License-Identifier: MIT
/** `main` reports its saved state applied once the load settles, and shows the notices once. */
import "@/test/prefs-state-fixture";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowGetSlice: vi.fn().mockRejectedValue(new Error("no registry")),
  windowMainStateApplied: vi.fn(),
  windowReady: vi.fn().mockResolvedValue(undefined),
  windowConfirmMainFlush: vi.fn().mockResolvedValue(undefined),
}));

import { logger } from "@/shared/lib/logger";
import { flushViewerForProfileSwitch, useViewerStore } from "@/shared/stores/viewer-store";
import {
  loadAppState,
  saveAppState,
  windowConfirmMainFlush,
  windowGetSlice,
  windowMainStateApplied,
  windowReady,
} from "@/tauri/commands";

import {
  markSeqApplied,
  reportMainStateApplied,
  resetBootReturnForTests,
  takeAppliedSeqs,
} from "./boot-return";
import { createSliceHolder, startRegistryClient } from "./registry-client";

const applied = vi.mocked(windowMainStateApplied);
const notices = vi.spyOn(toast, "info").mockImplementation(() => "");
const warns = vi.spyOn(logger, "warn").mockImplementation(() => {});
vi.spyOn(logger, "error").mockImplementation(() => {});

/** `App`'s viewer-restore order: the load, then the report. */
const boot = () =>
  useViewerStore
    .getState()
    .loadPersistedState()
    .then(() => reportMainStateApplied());

beforeEach(() => {
  applied.mockReset().mockResolvedValue({ notices: [] });
  notices.mockClear();
  warns.mockClear();
  vi.mocked(windowReady).mockClear();
  resetBootReturnForTests();
});

describe("reportMainStateApplied", () => {
  it("is called once, after the load applies", async () => {
    const order: string[] = [];
    vi.mocked(loadAppState).mockImplementationOnce(async () => {
      order.push("load");
      return "{}";
    });
    applied.mockImplementationOnce(async () => {
      order.push("applied");
      return { notices: [] };
    });
    await boot();
    expect(order).toEqual(["load", "applied"]);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("is called once even after a failed load", async () => {
    vi.mocked(loadAppState).mockRejectedValueOnce(new Error("no prefs"));
    await boot();
    expect(useViewerStore.getState().stateLoaded).toBe(true);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("toasts each notice once", async () => {
    applied.mockResolvedValue({ notices: ["Saved windows couldn't be read.", "Gone: a.md"] });
    await boot();
    expect(notices.mock.calls.map(([text]) => text)).toEqual([
      "Saved windows couldn't be read.",
      "Gone: a.md",
    ]);
  });

  it("logs a failed report and shows nothing", async () => {
    applied.mockRejectedValue(new Error("refused"));
    await reportMainStateApplied();
    expect(notices).not.toHaveBeenCalled();
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("refused"));
  });

  it("main's window_ready path reports nothing: only the applied report does", async () => {
    vi.mocked(windowGetSlice).mockResolvedValueOnce({
      label: "main",
      kind: "main",
      number: 1,
      version: 1,
      layoutRef: null,
      items: [],
      pending: false,
    });
    const off = await startRegistryClient(
      {
        label: "main",
        listen: async () => () => {},
        getSlice: windowGetSlice,
        ready: windowReady,
      },
      createSliceHolder(() => {}),
    );
    off();
    expect(windowReady).toHaveBeenCalledTimes(1);
    expect(applied).not.toHaveBeenCalled();
    expect(notices).not.toHaveBeenCalled();
  });
});

describe("main's save confirms the returned items it applied", () => {
  const confirm = vi.mocked(windowConfirmMainFlush);
  const save = vi.mocked(saveAppState);
  const flush = () => useViewerStore.getState().flushPersist();

  beforeEach(async () => {
    await boot();
    await flush();
    confirm.mockReset().mockResolvedValue(undefined);
    save.mockReset().mockResolvedValue(undefined);
  });

  it("a flush confirms the seqs applied before it, after the save", async () => {
    const order: string[] = [];
    save.mockImplementationOnce(async () => void order.push("save"));
    confirm.mockImplementationOnce(async () => void order.push("confirm"));
    markSeqApplied(7);
    markSeqApplied(9);
    await flush();
    expect(order).toEqual(["save", "confirm"]);
    expect(confirm.mock.calls).toEqual([[[7, 9]]]);
  });

  it("an item still opening is not in that flush's confirm", async () => {
    markSeqApplied(7);
    await flush();
    // 8 opens after the save above: the next save confirms it.
    markSeqApplied(8);
    await flush();
    expect(confirm.mock.calls).toEqual([[[7]], [[8]]]);
  });

  it("a null seq is never confirmed, and nothing to confirm sends nothing", async () => {
    markSeqApplied(null);
    await flush();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("a confirmed seq is not confirmed again", async () => {
    markSeqApplied(7);
    await flush();
    await flush();
    expect(confirm.mock.calls).toEqual([[[7]]]);
  });

  it("the debounce timer's save confirms", async () => {
    markSeqApplied(4);
    useViewerStore.getState().persistState();
    await vi.waitFor(() => expect(confirm.mock.calls).toEqual([[[4]]]), { timeout: 2000 });
  });

  it("the profile switch's strict flush confirms", async () => {
    markSeqApplied(5);
    await flushViewerForProfileSwitch();
    expect(confirm.mock.calls).toEqual([[[5]]]);
  });

  it("a failed save confirms nothing; the next save confirms its seqs", async () => {
    save.mockRejectedValueOnce(new Error("disk full"));
    markSeqApplied(6);
    await flush();
    expect(confirm).not.toHaveBeenCalled();
    await flush();
    expect(confirm.mock.calls).toEqual([[[6]]]);
  });

  it("a failed confirm keeps the save and its seqs", async () => {
    confirm.mockRejectedValueOnce(new Error("registry gone"));
    markSeqApplied(3);
    await expect(flush()).resolves.toBeUndefined();
    expect(warns).toHaveBeenCalledWith("windows", expect.stringContaining("registry gone"));
    expect(takeAppliedSeqs()).toEqual([3]);
  });
});
