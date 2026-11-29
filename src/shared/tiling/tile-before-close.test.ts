// SPDX-License-Identifier: MIT
/**
 * The one ask before tiles close: every registered check asks in turn, and the close goes on
 * only when each lets it. A refusal or a failing check stops it with its reason and fix, and
 * the checks after it are never asked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { beforeClose, CLOSED, registerBeforeClose, type CloseResult } from "./tile-before-close";

const CANCELLED: CloseResult = { closed: false, reason: "cancelled", fix: "Close it again." };

const unregister: Array<() => void> = [];
const register = (check: Parameters<typeof registerBeforeClose>[0]) => {
  const off = registerBeforeClose(check);
  unregister.push(off);
  return off;
};

afterEach(() => {
  for (const off of unregister.splice(0)) off();
});

describe("beforeClose", () => {
  it("closes when no check is registered", async () => {
    await expect(beforeClose(["shell-1"])).resolves.toEqual(CLOSED);
  });

  it("stops at the first check that refuses, with its refusal: the next is never asked", async () => {
    const first = vi.fn(async () => CANCELLED);
    const second = vi.fn(async () => CLOSED);
    register(first);
    register(second);
    await expect(beforeClose(["shell-1"])).resolves.toEqual(CANCELLED);
    expect(first).toHaveBeenCalledWith(["shell-1"], {});
    expect(second).not.toHaveBeenCalled();
  });

  it("asks the next check once the first confirms, and a cancel there stops the close", async () => {
    const order: string[] = [];
    register(async () => {
      order.push("first");
      return CLOSED;
    });
    register(async () => {
      order.push("second");
      return CANCELLED;
    });
    await expect(beforeClose(["shell-1"], { confirm: true })).resolves.toEqual(CANCELLED);
    expect(order).toEqual(["first", "second"]);
  });

  it("reads a rejecting or throwing check as a refusal that names the fix", async () => {
    const failed = { closed: false, reason: "checkFailed", fix: expect.stringMatching(/again/) };
    register(async () => {
      throw new Error("probe failed");
    });
    await expect(beforeClose(["shell-1"])).resolves.toEqual(failed);
    unregister.splice(0).forEach((off) => off());
    register(() => {
      throw new Error("sync throw");
    });
    await expect(beforeClose(["shell-1"])).resolves.toEqual(failed);
  });

  it("asks only checks still registered, each with the keys and the scope", async () => {
    const gone = vi.fn(async () => CANCELLED);
    const off = register(gone);
    off();
    const kept = vi.fn(async () => CLOSED);
    register(kept);
    const ask = vi.fn(async () => true);
    const scope = { ask, confirm: true };
    await expect(beforeClose(["a", "b"], scope)).resolves.toEqual(CLOSED);
    expect(gone).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledWith(["a", "b"], scope);
  });
});
