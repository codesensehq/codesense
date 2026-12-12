// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({
  windowPinsRead: vi.fn(),
  windowPinsWrite: vi.fn(),
}));
const flag = vi.hoisted(() => ({ on: true }));

vi.mock("@/tauri/commands", () => commands);
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(flag.on) }));

import { WINDOW_PINS_MAX, readWindowPins, writeWindowPins } from "./window-pins";

beforeEach(() => {
  flag.on = true;
  commands.windowPinsRead.mockReset().mockResolvedValue(["agent:acme:core/dev"]);
  commands.windowPinsWrite.mockReset().mockResolvedValue({ ok: true });
});

describe("a window's pins", () => {
  it("are read for the calling window, which passes no label the host would trust", async () => {
    expect(await readWindowPins()).toEqual(["agent:acme:core/dev"]);
    expect(commands.windowPinsRead).toHaveBeenCalledWith();
  });

  it("are replaced with one write of the whole list", async () => {
    const keys = ["tab_7F3e", "agent:acme:core/dev", "ws-1a2b3c"];
    expect(await writeWindowPins(keys)).toEqual({ ok: true });
    expect(commands.windowPinsWrite).toHaveBeenCalledTimes(1);
    expect(commands.windowPinsWrite).toHaveBeenCalledWith(keys);
  });

  it("take a 64th pin and refuse a 65th, as the store says", async () => {
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `ws-${i}`);
    expect(await writeWindowPins(keys(WINDOW_PINS_MAX))).toEqual({ ok: true });
    commands.windowPinsWrite.mockResolvedValue({ refused: "full" });
    expect(await writeWindowPins(keys(WINDOW_PINS_MAX + 1))).toEqual({ refused: "full" });
    expect(WINDOW_PINS_MAX).toBe(64);
  });

  it("refuse a write with no active org", async () => {
    commands.windowPinsWrite.mockResolvedValue({ refused: "no-org" });
    expect(await writeWindowPins(["ws-1a2b3c"])).toEqual({ refused: "no-org" });
  });

  it("with the tiles flag off, read none and write nothing", async () => {
    flag.on = false;
    expect(await readWindowPins()).toEqual([]);
    expect(await writeWindowPins(["ws-1a2b3c"])).toEqual({ refused: "flag-off" });
    expect(commands.windowPinsRead).not.toHaveBeenCalled();
    expect(commands.windowPinsWrite).not.toHaveBeenCalled();
  });
});
