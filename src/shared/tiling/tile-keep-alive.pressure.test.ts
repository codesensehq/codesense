// SPDX-License-Identifier: MIT
/**
 * The keep-alive under memory pressure: the hidden-body cap halves from 10 to 5 while the
 * renderer is over the watchdog's ceiling and returns to 10 when it clears. The policy is the
 * same pass at either cap: least recently shown out first, never a protected body.
 */
import { afterEach, describe, expect, it } from "vitest";

import { VIEWER_PERF } from "@/shared/lib/viewer-perf-config";

import {
  evictHidden,
  registerKeepPredicate,
  resetKeepPredicatesForTests,
  tileKeepAliveCap,
} from "./tile-keep-alive";

/** `n` hidden keys, least recently shown first. */
const hidden = (n: number, prefix = "t") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

afterEach(() => resetKeepPredicatesForTests());

describe("the tile keep-alive cap under memory pressure", () => {
  it("is 10 without pressure and 5 under it", () => {
    expect(VIEWER_PERF.tileKeepAliveMaxHidden).toBe(10);
    expect(VIEWER_PERF.tileKeepAlivePressureMaxHidden).toBe(5);
    expect(tileKeepAliveCap(false)).toBe(10);
    expect(tileKeepAliveCap(true)).toBe(5);
  });

  it("evicts the least recently shown down to 5 when the cap halves", () => {
    const keys = hidden(10);
    expect(evictHidden({ hidden: keys, cap: tileKeepAliveCap(false) })).toEqual([]);
    expect(evictHidden({ hidden: keys, cap: tileKeepAliveCap(true) })).toEqual([
      "t0",
      "t1",
      "t2",
      "t3",
      "t4",
    ]);
  });

  it("never evicts a pin, a cell's active tab or a dirty edit's key under the halved cap", () => {
    const dirty = new Set(["t1"]);
    registerKeepPredicate((key) => dirty.has(key));
    const evicted = evictHidden({
      hidden: hidden(10),
      cap: tileKeepAliveCap(true),
      pins: new Set(["t0"]),
      keep: (key) => key === "t2",
    });
    expect(evicted).toEqual(["t3", "t4", "t5", "t6", "t7"]);
  });

  it("keeps every protected body when they alone exceed 5, evicts all others and stops", () => {
    registerKeepPredicate((key) => key.startsWith("p"));
    const keys = [...hidden(3, "p"), "o0", ...hidden(3, "q"), "o1"];
    const evicted = evictHidden({
      hidden: keys,
      cap: tileKeepAliveCap(true),
      pins: new Set(["q0", "q1", "q2"]),
    });
    expect(evicted).toEqual(["o0", "o1"]);
  });

  it("evicts nothing when the cap returns to 10", () => {
    // The 5 bodies the halved cap kept stay; the clear only raises the ceiling.
    expect(evictHidden({ hidden: hidden(5, "k"), cap: tileKeepAliveCap(false) })).toEqual([]);
  });
});
