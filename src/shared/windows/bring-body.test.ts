// SPDX-License-Identifier: MIT
/** Bring here's body move (`bring-body.ts`): which refusals show a toast. */
import { afterEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ bring: vi.fn(), toastError: vi.fn() }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<object>()),
  windowBringItem: io.bring,
}));
vi.mock("sonner", async (original) => ({
  ...(await original<object>()),
  toast: { error: io.toastError },
}));

import { bringTileBody } from "./bring-body";

const AGENT = "agent:acme:core/dev";

afterEach(() => vi.clearAllMocks());

describe("bringTileBody", () => {
  it("shows nothing for a terminal tile still attaching, which its owner answers dirty", async () => {
    io.bring.mockResolvedValue({ status: "refused", reason: "dirty" });
    expect(await bringTileBody(AGENT)).toEqual({ status: "refused", reason: "dirty" });
    expect(io.bring).toHaveBeenCalledWith({ kind: "tile", team: "acme:core", id: AGENT }, null);
    expect(io.toastError).not.toHaveBeenCalled();
  });

  it("shows the refusing check's own text, as the terminal check writes it", async () => {
    io.bring.mockResolvedValue({
      status: "refused",
      reason: "terminal_remote",
      text: "On another Mac",
    });
    await bringTileBody(AGENT);
    expect(io.toastError).toHaveBeenCalledWith("On another Mac");
  });

  it("is refused gone, with its text shown, when the command fails", async () => {
    io.bring.mockRejectedValue(new Error("no runtime"));
    expect(await bringTileBody(AGENT)).toEqual({ status: "refused", reason: "gone" });
    expect(io.toastError).toHaveBeenCalledTimes(1);
  });
});
