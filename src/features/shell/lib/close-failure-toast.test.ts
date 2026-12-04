// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { CLOSED, type CloseResult } from "@/shared/tiling/tile-before-close";

import { sayIfCloseFails } from "./close-failure-toast";

const refused = (reason: string, fix = `fix for ${reason}`) =>
  ({ closed: false, reason, fix }) as CloseResult;

/** Says of `close` for tab `label`, once its promise has settled. */
async function say(close: CloseResult | Error, label = "zsh") {
  sayIfCloseFails(close instanceof Error ? Promise.reject(close) : Promise.resolve(close), label);
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => vi.clearAllMocks());

describe("sayIfCloseFails", () => {
  it.each(["checkFailed", "probeFailed", "runningJob"])(
    "a %s close says it couldn't close the tab, and why",
    async (reason) => {
      await say(refused(reason));
      expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “zsh”", {
        description: `fix for ${reason}`,
      });
    },
  );

  it("a shell that couldn't be ended says it is still running in the tray", async () => {
    await say(refused("endFailed"));
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “zsh”", {
      description: "It’s still running in this workspace’s tray.",
    });
  });

  it("a rejected close says it couldn't close the tab, with the error", async () => {
    await say(new Error("host gone"), "Triage");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
      description: "host gone",
    });
  });

  it.each(["cancelled", "notHeld", "unsavedEdits"])("a %s close stays silent", async (reason) => {
    await say(refused(reason));
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("a close that happened stays silent", async () => {
    await say(CLOSED);
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
