// SPDX-License-Identifier: MIT
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { resetTileCodeStatusForTests, setTileCodeStatus } from "../lib/tile-code-status";
import { CodeStatusLine } from "./code-status-line";

const KEY = "doc:acme:core/app.ts";
const cursor = { line: 3, column: 5, selections: 1, selectedChars: 0, scope: null, totalLines: 9 };

afterEach(() => {
  cleanup();
  resetTileCodeStatusForTests();
});

describe("CodeStatusLine", () => {
  it("shows nothing before the editor has reported", () => {
    render(<CodeStatusLine tileKey={KEY} />);
    expect(screen.queryByTestId("code-status-line")).toBeNull();
  });

  it("reads language · Ln, Col · Spaces · encoding", () => {
    render(<CodeStatusLine tileKey={KEY} />);
    act(() =>
      setTileCodeStatus(KEY, "tiles", {
        language: "typescript",
        cursor,
        indentation: { useTabs: false, size: 2 },
      }),
    );
    expect(screen.getByTestId("code-status-line").textContent).toBe(
      "TypeScript·Ln 3, Col 5·Spaces: 2·UTF-8",
    );
  });

  it("follows the cursor and says how much is selected", () => {
    render(<CodeStatusLine tileKey={KEY} />);
    act(() =>
      setTileCodeStatus(KEY, "tiles", {
        language: "typescript",
        cursor: { ...cursor, line: 7, column: 1, selectedChars: 12 },
        indentation: { useTabs: true, size: 4 },
      }),
    );
    const text = screen.getByTestId("code-status-line").textContent;
    expect(text).toContain("Ln 7, Col 1 (12 selected)");
    expect(text).toContain("Tab Size: 4");
  });
});
