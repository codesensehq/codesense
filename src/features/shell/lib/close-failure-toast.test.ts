// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { CLOSED, type CloseResult } from "@/shared/tiling/tile-before-close";

import { closeFailureToast } from "./close-failure-toast";

const refused = (reason: string, fix = `fix for ${reason}`) =>
  ({ closed: false, reason, fix }) as CloseResult;

beforeEach(() => vi.clearAllMocks());

describe("closeFailureToast", () => {
  it.each(["checkFailed", "probeFailed", "runningJob"])(
    "a %s close says it couldn't close the tab, and why",
    (reason) => {
      closeFailureToast(refused(reason), "zsh");
      expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “zsh”", {
        description: `fix for ${reason}`,
      });
    },
  );

  it("a shell that couldn't be ended says it is still running in the tray", () => {
    closeFailureToast(refused("endFailed"), "zsh");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “zsh”", {
      description: "It’s still running in this workspace’s tray.",
    });
  });

  it("a rejected close says it couldn't close the tab, with the error", () => {
    closeFailureToast({ rejected: new Error("host gone") }, "Triage");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
      description: "host gone",
    });
  });

  it.each(["cancelled", "notHeld", "unsavedEdits"])("a %s close stays silent", (reason) => {
    closeFailureToast(refused(reason), "zsh");
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("a close that happened stays silent", () => {
    closeFailureToast(CLOSED, "zsh");
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
