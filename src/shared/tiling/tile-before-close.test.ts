// SPDX-License-Identifier: MIT
/**
 * The one ask before tiles close: every registered check asks in turn, and the close goes on
 * only when each says yes. A cancel or a failing check stops it, and the checks after it are
 * never asked.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

import { beforeClose, registerBeforeClose } from "./tile-before-close";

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
  it("resolves true when no check is registered", async () => {
    await expect(beforeClose(["shell-1"])).resolves.toBe(true);
  });

  it("stops at the first check that cancels: the next is never asked", async () => {
    const first = vi.fn(async () => false);
    const second = vi.fn(async () => true);
    register(first);
    register(second);
    await expect(beforeClose(["shell-1"])).resolves.toBe(false);
    expect(first).toHaveBeenCalledWith(["shell-1"], { teamKey: null });
    expect(second).not.toHaveBeenCalled();
  });

  it("asks the next check once the first confirms, and a cancel there stops the close", async () => {
    const order: string[] = [];
    register(async () => {
      order.push("first");
      return true;
    });
    register(async () => {
      order.push("second");
      return false;
    });
    await expect(beforeClose(["shell-1"], { teamKey: "acme:alpha" })).resolves.toBe(false);
    expect(order).toEqual(["first", "second"]);
  });

  it("reads a rejecting or throwing check as a cancel", async () => {
    register(async () => {
      throw new Error("probe failed");
    });
    await expect(beforeClose(["shell-1"])).resolves.toBe(false);
    unregister.splice(0).forEach((off) => off());
    register(() => {
      throw new Error("sync throw");
    });
    await expect(beforeClose(["shell-1"])).resolves.toBe(false);
  });

  it("asks only checks still registered, each with the keys and the team", async () => {
    const gone = vi.fn(async () => false);
    const off = register(gone);
    off();
    const kept = vi.fn(async () => true);
    register(kept);
    await expect(beforeClose(["a", "b"], { teamKey: "acme:alpha" })).resolves.toBe(true);
    expect(gone).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledWith(["a", "b"], { teamKey: "acme:alpha" });
  });
});
