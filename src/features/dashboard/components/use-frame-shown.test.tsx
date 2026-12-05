// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useFrameShown } from "./use-frame-shown";

type Size = { width: number; height: number };

let intersect: ((entries: Array<{ boundingClientRect: Size }>) => void) | undefined;
let resize: (() => void) | undefined;

beforeEach(() => {
  intersect = resize = undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof intersect) {
        intersect = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

function frameOf(size: Size) {
  const frame = document.createElement("iframe");
  frame.getBoundingClientRect = () => ({ ...size }) as DOMRect;
  return { frame, size };
}

describe("useFrameShown", () => {
  it("is shown while no frame is known", () => {
    const { result } = renderHook(() => useFrameShown(null));
    expect(result.current).toBe(true);
  });

  it("follows the intersection report of an unsized, then hidden frame", () => {
    const { frame } = frameOf({ width: 300, height: 400 });
    const { result } = renderHook(() => useFrameShown(frame));
    act(() => intersect!([{ boundingClientRect: { width: 0, height: 0 } }]));
    expect(result.current).toBe(false);
  });

  it("shows a frame that first had no area once it is sized, with no new intersection report", () => {
    const { frame, size } = frameOf({ width: 0, height: 0 });
    const { result } = renderHook(() => useFrameShown(frame));
    // First seen unplaced, as a tile body mounted before the host sizes it.
    act(() => intersect!([{ boundingClientRect: { width: 0, height: 0 } }]));
    expect(result.current).toBe(false);
    // The host places it; an element that still intersects reports nothing more.
    size.width = 360;
    size.height = 800;
    act(() => resize!());
    expect(result.current).toBe(true);
  });

  it("hides a frame whose area goes", () => {
    const { frame, size } = frameOf({ width: 360, height: 800 });
    const { result } = renderHook(() => useFrameShown(frame));
    size.width = 0;
    act(() => resize!());
    expect(result.current).toBe(false);
  });
});
