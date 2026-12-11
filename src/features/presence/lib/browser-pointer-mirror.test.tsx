// SPDX-License-Identifier: MIT
/**
 * The agent's cursor over a Browser tab: the web cursor's target or rest on the tab's page goes to
 * its native overlay, relative to the tab; home, the dock and other tiles never do. The overlay
 * gets the look and state, the arrival is passed on so the browser's act lands after the cursor,
 * and the cursor comes off the page when it leaves or unmounts.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
  pointer: vi.fn(async (_tile: string, _session: string, _view: unknown) => {}),
  arrived: vi.fn(async (_tile: string) => {}),
}));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  browserPointer: calls.pointer,
  browserCursorArrived: calls.arrived,
}));
vi.mock("./cursor-arrivals", () => ({ awaitArrival: () => Promise.resolve() }));

import {
  browserCursorOf,
  faceImage,
  useBrowserArrivals,
  isBrowserTile,
  resolvedColor,
  useBrowserPointerMirror,
  type MirroredCursor,
} from "./browser-pointer-mirror";

const FRAME = { left: 100, top: 50, width: 400, height: 300 };
const base = {
  tile: "browser:t1",
  frame: FRAME,
  ms: 320,
  name: "Ada",
  color: "#3366ff",
  face: { kind: "mark", text: "A", color: "#3366ff" } as const,
  bubble: null,
  pressing: false,
  faded: false,
};

beforeEach(() => {
  calls.pointer.mockClear();
  calls.arrived.mockClear();
});

describe("browserCursorOf", () => {
  it("is the target or rest point on the tab's page, relative to the tab", () => {
    const at = { x: 160, y: 90 };
    expect(browserCursorOf({ ...base, dest: { kind: "target", at } })).toMatchObject({
      tile: "browser:t1",
      x: 60,
      y: 40,
      ms: 320,
    });
    expect(browserCursorOf({ ...base, dest: { kind: "rest", at } })?.x).toBe(60);
  });

  it("is nothing off the page, at home or the dock, or over another tile", () => {
    expect(browserCursorOf({ ...base, dest: { kind: "target", at: { x: 10, y: 90 } } })).toBeNull();
    expect(browserCursorOf({ ...base, dest: { kind: "home", at: { x: 160, y: 90 } } })).toBeNull();
    expect(browserCursorOf({ ...base, dest: { kind: "dock" } })).toBeNull();
    expect(
      browserCursorOf({
        ...base,
        tile: "app:mail",
        dest: { kind: "target", at: { x: 160, y: 90 } },
      }),
    ).toBeNull();
  });
});

describe("the mirror's helpers", () => {
  it("knows a Browser tab's key", () => {
    expect(isBrowserTile("browser:t1")).toBe(true);
    expect(isBrowserTile("app:mail")).toBe(false);
    expect(isBrowserTile(null)).toBe(false);
  });

  it("resolves a CSS variable against the document, and leaves a colour alone", () => {
    document.documentElement.style.setProperty("--ring", "#123456");
    expect(resolvedColor("var(--ring)")).toBe("#123456");
    expect(resolvedColor("#abcdef")).toBe("#abcdef");
  });

  it("draws no face without a canvas", async () => {
    expect(await faceImage({ kind: "mark", text: "A", color: null }, "#fff")).toBeNull();
  });
});

describe("useBrowserPointerMirror", () => {
  it("sends the cursor and takes it off when it goes", async () => {
    const cursor: MirroredCursor = {
      tile: "browser:t1",
      x: 60,
      y: 40,
      ms: 320,
      name: "Ada",
      color: "#3366ff",
      face: { kind: "mark", text: "A", color: "#3366ff" },
      bubble: "On it",
      pressing: true,
      faded: false,
    };
    const { rerender, unmount } = renderHook(
      ({ c }: { c: MirroredCursor | null }) => useBrowserPointerMirror("tab-ada", c),
      { initialProps: { c: cursor as MirroredCursor | null } },
    );
    await waitFor(() => expect(calls.pointer).toHaveBeenCalled());
    expect(calls.pointer.mock.calls[0]![0]).toBe("browser:t1");
    expect(calls.pointer.mock.calls[0]![1]).toBe("tab-ada");
    expect(calls.pointer.mock.calls[0]![2]).toMatchObject({
      session: "tab-ada",
      x: 60,
      y: 40,
      bubble: "On it",
      pressing: true,
    });
    rerender({ c: null });
    await waitFor(() =>
      expect(calls.pointer).toHaveBeenLastCalledWith("browser:t1", "tab-ada", null),
    );
    unmount();
  });

  it("moving to another Browser tab at the same spot takes it off the old tab and draws it on the new", async () => {
    const cursor: MirroredCursor = {
      tile: "browser:t1",
      x: 60,
      y: 40,
      ms: 320,
      name: "Ada",
      color: "#3366ff",
      face: { kind: "mark", text: "A", color: "#3366ff" },
      bubble: null,
      pressing: false,
      faded: false,
    };
    const { rerender, unmount } = renderHook(
      ({ c }: { c: MirroredCursor }) => useBrowserPointerMirror("tab-ada", c),
      { initialProps: { c: cursor } },
    );
    await waitFor(() =>
      expect(calls.pointer).toHaveBeenCalledWith("browser:t1", "tab-ada", expect.anything()),
    );
    rerender({ c: { ...cursor, tile: "browser:t2" } });
    await waitFor(() =>
      expect(calls.pointer).toHaveBeenCalledWith(
        "browser:t2",
        "tab-ada",
        expect.objectContaining({ x: 60, y: 40 }),
      ),
    );
    expect(calls.pointer).toHaveBeenCalledWith("browser:t1", "tab-ada", null);
    unmount();
  });
});

describe("useBrowserArrivals", () => {
  it("passes each step's arrival in a Browser tab on, with or without a cursor drawn", async () => {
    const { rerender } = renderHook(
      ({ at }: { at: number }) => useBrowserArrivals("tab-ada", "browser:t1", at),
      { initialProps: { at: 7 } },
    );
    await waitFor(() => expect(calls.arrived).toHaveBeenCalledTimes(1));
    rerender({ at: 8 });
    await waitFor(() => expect(calls.arrived).toHaveBeenCalledTimes(2));
    expect(calls.arrived).toHaveBeenLastCalledWith("browser:t1");
  });

  it("does nothing for a step in another kind of tile", async () => {
    renderHook(() => useBrowserArrivals("tab-ada", "app:mail", 7));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.arrived).not.toHaveBeenCalled();
  });
});
