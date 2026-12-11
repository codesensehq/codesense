// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { createOrderedWriter } from "./ordered-writer";

/** A send whose calls settle when the test says, in any order. */
function controlledSend() {
  const calls: Array<{ data: string; settle: (ok: boolean) => void }> = [];
  const send = (data: string) =>
    new Promise<void>((resolve, reject) =>
      calls.push({ data, settle: (ok) => (ok ? resolve() : reject(new Error("refused"))) }),
    );
  return { calls, send };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a session's input", () => {
  it("is sent one write at a time, in the order typed, with what came meanwhile as one write", async () => {
    const { calls, send } = controlledSend();
    const write = createOrderedWriter(send);
    write("t");
    write("y");
    write("p");
    // Only the first is in flight; the rest wait behind it.
    expect(calls.map((c) => c.data)).toEqual(["t"]);
    write("e");
    calls[0]!.settle(true);
    await tick();
    expect(calls.map((c) => c.data)).toEqual(["t", "ype"]);
    calls[1]!.settle(true);
    await tick();
    expect(calls).toHaveLength(2);
  });

  it("goes on after a write that failed, still in order", async () => {
    const { calls, send } = controlledSend();
    const write = createOrderedWriter(send);
    write("a");
    write("b");
    calls[0]!.settle(false);
    await tick();
    expect(calls.map((c) => c.data)).toEqual(["a", "b"]);
  });

  it("never has two writes in flight at once, however fast the keys come", async () => {
    const { calls, send } = controlledSend();
    const write = createOrderedWriter(send);
    const typed = "fast typing at fifteen keys a tenth";
    let settled = 0;
    for (const [i, key] of [...typed].entries()) {
      write(key);
      expect(calls.length - settled).toBeLessThanOrEqual(1);
      // Every third key, the write in flight lands.
      if (i % 3 === 2 && calls.length > settled) {
        calls[settled++]!.settle(true);
        await tick();
      }
    }
    while (calls.length > settled) {
      calls[settled++]!.settle(true);
      await tick();
    }
    expect(calls.map((c) => c.data).join("")).toBe(typed);
  });
});
