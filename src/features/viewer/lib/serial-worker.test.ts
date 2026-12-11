// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { serialWorker } from "./serial-worker";

/** A fake worker: records what it was sent; a test answers by hand. */
class FakeWorker extends EventTarget {
  static made: FakeWorker[] = [];
  sent: { id: number }[] = [];
  terminated = false;
  constructor() {
    super();
    FakeWorker.made.push(this);
  }
  postMessage(message: { id: number }) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  answer(data: Record<string, unknown>) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

const make = () =>
  serialWorker<string>({
    make: () => new FakeWorker() as unknown as Worker,
    timeoutMs: 1_000,
    timeoutError: () => new Error("too slow"),
    reply: (data) => {
      const d = data as { ok: boolean; out?: string; error?: string };
      return d.ok ? (d.out ?? "") : new Error(d.error);
    },
  });

beforeEach(() => {
  FakeWorker.made = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("serialWorker", () => {
  it("reads one file at a time, in order", async () => {
    const run = make();
    const a = run({ n: 1 }, []);
    const b = run({ n: 2 }, []);
    const worker = FakeWorker.made[0]!;
    expect(worker.sent).toEqual([{ id: 1, n: 1 }]);
    worker.answer({ id: 1, ok: true, out: "one" });
    await expect(a).resolves.toBe("one");
    expect(worker.sent).toEqual([
      { id: 1, n: 1 },
      { id: 2, n: 2 },
    ]);
    worker.answer({ id: 2, ok: false, error: "bad file" });
    await expect(b).rejects.toThrow("bad file");
  });

  it("gives up on a file that takes too long, so the next one is read by a new worker", async () => {
    const run = make();
    const slow = run({ n: 1 }, []);
    const next = run({ n: 2 }, []);
    vi.advanceTimersByTime(1_000);
    await expect(slow).rejects.toThrow("too slow");
    expect(FakeWorker.made[0]!.terminated).toBe(true);
    const fresh = FakeWorker.made[1]!;
    expect(fresh.sent).toEqual([{ id: 2, n: 2 }]);
    fresh.answer({ id: 2, ok: true, out: "two" });
    await expect(next).resolves.toBe("two");
  });

  it("drops a file no longer wanted, and never reads it", async () => {
    const run = make();
    const first = run({ n: 1 }, []);
    const abort = new AbortController();
    const dropped = run({ n: 2 }, [], abort.signal);
    abort.abort();
    await expect(dropped).rejects.toThrow("no longer needed");
    const worker = FakeWorker.made[0]!;
    worker.answer({ id: 1, ok: true, out: "one" });
    await expect(first).resolves.toBe("one");
    expect(worker.sent).toEqual([{ id: 1, n: 1 }]);
  });

  it("fails the file a crashed worker held, and reads the next with a new one", async () => {
    const run = make();
    const held = run({ n: 1 }, []);
    const next = run({ n: 2 }, []);
    FakeWorker.made[0]!.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    await expect(held).rejects.toThrow("boom");
    expect(FakeWorker.made[1]!.sent).toEqual([{ id: 2, n: 2 }]);
    void next.catch(() => {});
  });
});
