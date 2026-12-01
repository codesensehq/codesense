// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { resetNotFoundForTests, setNotFound, useNotFound } from "./not-found-store";

const GONE = { ref: "doc:acme:app/old.md", path: "app/old.md" };

afterEach(() => resetNotFoundForTests());

describe("setNotFound", () => {
  it("re-renders no tile for rows equal to what the file holds", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useNotFound(GONE.ref);
    });
    act(() => setNotFound("acme:fg", [GONE]));
    expect(result.current).toEqual(GONE);
    const after = renders;
    act(() => setNotFound("acme:fg", [{ ...GONE }]));
    act(() => setNotFound("acme:other", []));
    expect(renders).toBe(after);
    act(() => setNotFound("acme:fg", undefined));
    expect(result.current).toBeUndefined();
  });
});
