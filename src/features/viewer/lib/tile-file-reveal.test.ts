// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  parseReveal,
  requestReveal,
  resetTileRevealsForTests,
  takeReveal,
  useRevealRequest,
} from "./tile-file-reveal";

beforeEach(resetTileRevealsForTests);

describe("parseReveal", () => {
  it("reads digits, L12 and line=12 as a line", () => {
    expect(parseReveal("12")).toEqual({ line: 12 });
    expect(parseReveal("L12")).toEqual({ line: 12 });
    expect(parseReveal("line=12")).toEqual({ line: 12 });
    expect(parseReveal("12:4")).toEqual({ line: 12 });
  });
  it("reads anything else as a heading, without its # run", () => {
    expect(parseReveal("## Install steps")).toEqual({ heading: "Install steps" });
    expect(parseReveal("Intro")).toEqual({ heading: "Intro" });
  });
  it("reads nothing from an empty at", () => {
    expect(parseReveal("  ")).toBeNull();
    expect(parseReveal("##")).toBeNull();
  });
});

describe("a pending reveal", () => {
  it("waits for its tile, and is gone once taken", () => {
    requestReveal("doc:a:b/x.ts", { line: 3 });
    const { result } = renderHook(() => useRevealRequest("doc:a:b/x.ts"));
    expect(result.current?.target).toEqual({ line: 3 });
    act(() => takeReveal("doc:a:b/x.ts", result.current!.id));
    expect(result.current).toBeNull();
  });
  it("is not taken by a stale id once a newer request replaced it", () => {
    requestReveal("k", { line: 1 });
    const { result } = renderHook(() => useRevealRequest("k"));
    const first = result.current!.id;
    act(() => requestReveal("k", { line: 9 }));
    act(() => takeReveal("k", first));
    expect(result.current?.target).toEqual({ line: 9 });
  });
});
