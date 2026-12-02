// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { createMockBackend } from "../mock-backend";
import { resolveScenario } from "../scenario";

const pins = (n: number) => Array.from({ length: n }, (_, i) => `tab_${i + 1}`);

describe("the mock's window pins", () => {
  it("take up to 64 pins, refuse a 65th as the store does and keep what was there", async () => {
    const invoke = createMockBackend(resolveScenario(""), "?tiles=on");
    expect(await invoke("window_pins_write", { keys: pins(4) })).toEqual({ ok: true });
    expect(await invoke("window_pins_write", { keys: pins(64) })).toEqual({ ok: true });
    expect(await invoke("window_pins_write", { keys: pins(65) })).toEqual({ refused: "full" });
    expect(await invoke("window_pins_read", {})).toEqual(pins(64));
  });
});
