// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { fileSaveStateOf, resetFileSaveStateForTests } from "@/shared/tiling/file-save-state";

import { useFrameSaveState, type FrameSaveInput } from "./use-frame-save-state";

const PATH = "/x/app.ts";
const clean: FrameSaveInput = { editable: true, dirty: false, saving: false, saveError: null };

afterEach(resetFileSaveStateForTests);

function mount(on = true) {
  return renderHook(
    ({ input, active }: { input: FrameSaveInput; active: boolean }) =>
      useFrameSaveState(PATH, active, input),
    { initialProps: { input: clean, active: on } },
  );
}

describe("useFrameSaveState", () => {
  it("goes Edited → Saving → Saved, and reports an error in words", () => {
    const { rerender } = mount();
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "idle" });
    rerender({ input: { ...clean, dirty: true }, active: true });
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "edited" });
    rerender({ input: { ...clean, dirty: true, saving: true }, active: true });
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "saving" });
    rerender({ input: clean, active: true });
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "saved" });
    rerender({ input: { ...clean, dirty: true, saveError: "Disk is full." }, active: true });
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "error", message: "Disk is full." });
  });

  it("says readonly for a file the app will not edit", () => {
    const { rerender } = mount();
    rerender({ input: { ...clean, editable: false, readOnly: true }, active: true });
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "readonly" });
  });

  it("clears to idle when the editor leaves, and reports nothing while off", () => {
    const { rerender, unmount } = mount();
    rerender({ input: { ...clean, dirty: true }, active: true });
    unmount();
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "idle" });
    act(() => {});
    const off = mount(false);
    off.rerender({ input: { ...clean, dirty: true }, active: false });
    expect(fileSaveStateOf(PATH)).toEqual({ kind: "idle" });
  });
});
