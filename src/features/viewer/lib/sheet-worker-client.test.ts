// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SheetWorkerRequest } from "./sheet-types";

class FakeWorker {
  static made: FakeWorker[] = [];
  terminated = false;
  requests: SheetWorkerRequest[] = [];
  private listeners = new Map<string, ((event: unknown) => void)[]>();
  constructor() {
    FakeWorker.made.push(this);
  }
  addEventListener(type: string, fn: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  postMessage(request: SheetWorkerRequest) {
    this.requests.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  reply(data: unknown) {
    for (const fn of this.listeners.get("message") ?? []) fn({ data });
  }
}

vi.mock("./sheet.worker.ts?worker", () => ({ default: FakeWorker }));

type Client = typeof import("./sheet-worker-client");
let readSheets: Client["readSheets"];
let SHEET_TIMEOUT_MS: Client["SHEET_TIMEOUT_MS"];
let SheetLimitError: typeof import("./sheet-types").SheetLimitError;

beforeEach(async () => {
  vi.useFakeTimers();
  FakeWorker.made = [];
  // A new copy of the client for each test: it keeps its worker in the module.
  vi.resetModules();
  ({ readSheets, SHEET_TIMEOUT_MS } = await import("./sheet-worker-client"));
  ({ SheetLimitError } = await import("./sheet-types"));
});
afterEach(() => vi.useRealTimers());

describe("the sheet worker's time limit", () => {
  it("terminates a worker that takes too long and serves the next file with a new one", async () => {
    const first = readSheets(new ArrayBuffer(8));
    const firstResult = first.catch((e: unknown) => e);
    const second = readSheets(new ArrayBuffer(8));
    expect(FakeWorker.made).toHaveLength(1);
    expect(FakeWorker.made[0]!.requests).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(SHEET_TIMEOUT_MS);
    expect(await firstResult).toBeInstanceOf(SheetLimitError);
    expect(FakeWorker.made[0]!.terminated).toBe(true);
    expect(FakeWorker.made).toHaveLength(2);
    const replacement = FakeWorker.made[1]!;
    expect(replacement.requests).toHaveLength(1);

    replacement.reply({ id: replacement.requests[0]!.id, ok: true, workbook: { sheets: [] } });
    await expect(second).resolves.toEqual({ sheets: [] });
    expect(replacement.terminated).toBe(false);
  });

  it("rejects a limit the worker reports as too large, and an ordinary failure as plain", async () => {
    const big = readSheets(new ArrayBuffer(8)).catch((e: unknown) => e);
    const worker = FakeWorker.made.at(-1)!;
    worker.reply({ id: worker.requests[0]!.id, ok: false, error: "huge", tooLarge: true });
    expect(await big).toBeInstanceOf(SheetLimitError);

    const bad = readSheets(new ArrayBuffer(8)).catch((e: unknown) => e);
    const again = FakeWorker.made.at(-1)!;
    again.reply({ id: again.requests.at(-1)!.id, ok: false, error: "broken", tooLarge: false });
    const failure = await bad;
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(SheetLimitError);
    // A finished file stops its clock: no worker is terminated later.
    await vi.advanceTimersByTimeAsync(SHEET_TIMEOUT_MS * 2);
    expect(FakeWorker.made.at(-1)!.terminated).toBe(false);
  });
});
