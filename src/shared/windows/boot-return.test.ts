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
}));

import { logger } from "@/shared/lib/logger";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  loadAppState,
  windowGetSlice,
  windowMainStateApplied,
  windowReady,
} from "@/tauri/commands";

import { reportMainStateApplied } from "./boot-return";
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
