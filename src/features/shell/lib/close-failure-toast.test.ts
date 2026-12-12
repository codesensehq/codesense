// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { SAFE_ERROR_REASON } from "@/shared/lib/error-message";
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
    await say(new Error("The host has gone."), "Triage");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
      description: "The host has gone. The tab is still open.",
    });
  });

  it.each([
    ["a Debug-shaped", 'Io(Custom { kind: NotFound, error: "gone" })'],
    ["a JSON-shaped", '{"code":"HOST_GONE","detail":"socket closed"}'],
  ])("a rejection with %s error shows no raw text", async (_, raw) => {
    await say(new Error(raw), "Triage");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
      description: `${SAFE_ERROR_REASON} The tab is still open.`,
    });
  });

  it("a rejection whose reason has no stop ends it with one before saying the tab is open", async () => {
    await say(new Error("unavailable: terminal host not found"), "Triage");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
      description: "terminal host not found. The tab is still open.",
    });
  });

  it.each(["The host has gone!", "Is the host gone?", "The host is going…"])(
    "a rejection whose reason ends a sentence (%s) keeps it as it is",
    async (reason) => {
      await say(new Error(reason), "Triage");
      expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
        description: `${reason} The tab is still open.`,
      });
    },
  );

  it("a reason with a trailing space after its stop gets no second stop", async () => {
    await say(new Error("The host has gone. "), "Triage");
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Triage”", {
      description: "The host has gone. The tab is still open.",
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
