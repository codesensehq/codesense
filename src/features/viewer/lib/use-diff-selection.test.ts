// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const m = vi.hoisted(() => ({
  changeset: vi.fn(),
  commitChangeset: vi.fn(),
  commitRedline: vi.fn(),
  fileRedline: vi.fn(),
}));
vi.mock("./use-source-diff", () => ({
  useSourceChangeset: m.changeset,
  useSourceCommitChangeset: m.commitChangeset,
  useSourceCommitRedline: m.commitRedline,
  useSourceFileRedline: m.fileRedline,
}));

import { useDiffSelection } from "./use-diff-selection";

const file = (path: string) => ({ path }) as never;
const repo = { kind: "local", cwd: "/f" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  m.changeset.mockReturnValue({ files: [file("w.ts")], loading: false, error: null });
  m.commitChangeset.mockReturnValue({
    files: [file("a.ts"), file("b.ts")],
    loading: false,
    error: null,
  });
  m.commitRedline.mockReturnValue({ redline: null, error: null });
  m.fileRedline.mockReturnValue({ redline: null, error: null });
});

describe("useDiffSelection", () => {
  it("null selects the working tree and defaults to its first file", () => {
    const { result } = renderHook(() => useDiffSelection(repo, null));
    expect(result.current.files).toEqual([file("w.ts")]);
    expect(result.current.file).toBe("w.ts");
    expect(m.changeset).toHaveBeenCalledWith(repo, undefined, true, 0);
    expect(m.fileRedline.mock.calls[0][1]).toBe("w.ts");
    expect(m.commitRedline.mock.calls[0][2]).toBeNull();
  });

  it("a sha reads that commit, picks a file, and resets the pick on the next sha", () => {
    const { result, rerender } = renderHook(({ sha }) => useDiffSelection(repo, sha), {
      initialProps: { sha: "abc" as string | null },
    });
    expect(m.commitChangeset).toHaveBeenLastCalledWith("/f", "abc");
    expect(m.changeset.mock.calls.at(-1)?.[2]).toBe(false);
    act(() => result.current.selectFile("b.ts"));
    expect(result.current.file).toBe("b.ts");
    expect(m.commitRedline).toHaveBeenLastCalledWith("/f", "abc", "b.ts", undefined);
    rerender({ sha: "def" });
    expect(result.current.file).toBe("a.ts");
  });
});
