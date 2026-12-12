// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from "vitest";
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

/** The served `viewer.settings.<key>` row's value, or undefined with no row. */
async function servedSetting(search: string, key: string) {
  const invoke = createMockBackend(resolveScenario(""), search);
  const view = await invoke("configuration_prepare", { topic: "prefs", scope: "global" });
  let found: unknown;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      const row = node as { path?: unknown; value?: unknown };
      if (JSON.stringify(row.path) === JSON.stringify(["viewer", "settings", key]))
        found = row.value;
      else Object.values(node).forEach(walk);
    }
  };
  walk(view);
  return found;
}

describe("the mock's bottom slot switch", () => {
  /** The served `viewer.settings.tilesBottomSlot` row's value, or undefined with no row. */
  const setting = async (search: string) => {
    const invoke = createMockBackend(resolveScenario(""), search);
    const view = await invoke("configuration_prepare", { topic: "prefs", scope: "global" });
    let found: unknown;
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object") {
        const row = node as { path?: unknown; value?: unknown };
        if (JSON.stringify(row.path) === '["viewer","settings","tilesBottomSlot"]')
          found = row.value;
        else Object.values(node).forEach(walk);
      }
    };
    walk(view);
    return found;
  };

  afterEach(() => localStorage.removeItem("mock.tilesBottomSlot"));

  it("serves the setting on from the query or the local key, and not otherwise", async () => {
    expect(await setting("?tiles=on")).toBeUndefined();
    expect(await setting("?tiles=on&tilesBottomSlot=on")).toBe(true);
    localStorage.setItem("mock.tilesBottomSlot", "on");
    expect(await setting("?tiles=on")).toBe(true);
  });
});

describe("the mock's main slot switch", () => {
  const setting = (search: string) => servedSetting(search, "tilesMainWorkspace");

  afterEach(() => {
    localStorage.removeItem("mock.tilesMainWorkspace");
    localStorage.removeItem("mock.tilesBottomSlot");
  });

  it("serves the setting on from the query or the local key, and not otherwise", async () => {
    expect(await setting("?tiles=on")).toBeUndefined();
    expect(await setting("?tilesMainWorkspace=on")).toBeUndefined();
    expect(await setting("?tiles=on&tilesMainWorkspace=on")).toBe(true);
    localStorage.setItem("mock.tilesMainWorkspace", "on");
    expect(await setting("?tiles=on")).toBe(true);
  });

  it("serves both slots' settings side by side in a world with both on", async () => {
    const search = "?tiles=on&tilesBottomSlot=on&tilesMainWorkspace=on";
    expect(await servedSetting(search, "tilesBottomSlot")).toBe(true);
    expect(await servedSetting(search, "tilesMainWorkspace")).toBe(true);
    expect(await servedSetting("?tiles=on&tilesMainWorkspace=on", "tilesBottomSlot")).toBe(
      undefined,
    );
  });
});

describe("the mock's right slot switch", () => {
  const setting = (search: string) => servedSetting(search, "tilesRightSlot");

  afterEach(() => {
    localStorage.removeItem("mock.tilesRightSlot");
    localStorage.removeItem("mock.tilesBottomSlot");
  });

  it("serves the setting on from the query or the local key, and not otherwise", async () => {
    expect(await setting("?tiles=on")).toBeUndefined();
    expect(await setting("?tilesRightSlot=on")).toBeUndefined();
    expect(await setting("?tiles=on&tilesRightSlot=on")).toBe(true);
    localStorage.setItem("mock.tilesRightSlot", "on");
    expect(await setting("?tiles=on")).toBe(true);
  });

  it("turns the bottom slot on with it, which it needs", async () => {
    expect(await servedSetting("?tiles=on&tilesRightSlot=on", "tilesBottomSlot")).toBe(true);
    localStorage.setItem("mock.tilesRightSlot", "on");
    expect(await servedSetting("?tiles=on", "tilesBottomSlot")).toBe(true);
  });
});
