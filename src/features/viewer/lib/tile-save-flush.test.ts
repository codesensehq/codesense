// SPDX-License-Identifier: MIT
/** The per-tile flush a close runs before it leaves. */
import { afterEach, describe, expect, it } from "vitest";

import {
  flushTileFile,
  hasTileFlush,
  registerTileFlush,
  resetTileFlushesForTests,
} from "./tile-save-flush";

const KEY = "doc:acme:core/a.md";
afterEach(resetTileFlushesForTests);

describe("tile save flushes", () => {
  it("runs the registered flush, per copy, and reports its error", async () => {
    registerTileFlush(KEY, "tiles", async () => "disk full");
    expect(hasTileFlush(KEY, "tiles")).toBe(true);
    expect(hasTileFlush(KEY, "area")).toBe(false);
    await expect(flushTileFile(KEY, "tiles")).resolves.toBe("disk full");
    await expect(flushTileFile(KEY, "area")).resolves.toBeNull();
  });

  it("turns a throw into its message, and an unregister drops only its own flush", async () => {
    const off = registerTileFlush(KEY, "tiles", async () => {
      throw new Error("boom");
    });
    await expect(flushTileFile(KEY, "tiles")).resolves.toBe("boom");
    registerTileFlush(KEY, "tiles", async () => null);
    off();
    expect(hasTileFlush(KEY, "tiles")).toBe(true);
  });
});
