// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { CodeEditorHandle } from "@/shared/components/code-editor";

import {
  resetTileEditorHandlesForTests,
  setTileEditorHandle,
  useTileEditorHandle,
} from "./tile-editor-handle";

const handle = { focus: () => {} } as unknown as CodeEditorHandle;

afterEach(resetTileEditorHandlesForTests);

describe("tile editor handles", () => {
  it("hands a tile's bar the editor once it mounts, and takes it back when it leaves", () => {
    const { result } = renderHook(() => useTileEditorHandle("doc:a", "tiles"));
    expect(result.current).toBeNull();
    act(() => setTileEditorHandle("doc:a", "tiles", handle));
    expect(result.current).toBe(handle);
    act(() => setTileEditorHandle("doc:a", "tiles", null));
    expect(result.current).toBeNull();
  });

  it("keeps one entry per tile and per copy", () => {
    const { result } = renderHook(() => useTileEditorHandle("doc:a", "tiles"));
    act(() => setTileEditorHandle("doc:b", "tiles", handle));
    act(() => setTileEditorHandle("doc:a", "area", handle));
    expect(result.current).toBeNull();
  });
});
