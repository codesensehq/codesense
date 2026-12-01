// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { resetTileDirtyForTests, setTileFileDirty } from "../lib/tile-dirty-guard";
import {
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
  useTileEditDoneAsk,
} from "../lib/tile-file-edit";
import { FileTabControls } from "./file-tab-controls";

const NOTES = "doc:acme:core/notes.md";
const BOARD = "doc:acme:core/board.html";

beforeEach(() => {
  resetTileDirtyForTests();
  resetTileFileEditForTests();
});

function DoneAsks({ tileKey }: { tileKey: string }) {
  return <output data-done-asks={useTileEditDoneAsk(tileKey)} />;
}

describe("a file tab's controls", () => {
  it("offer Edit on a markdown file, which turns its tile's edit mode on", () => {
    render(<FileTabControls tileKey={NOTES} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(isTileFileEditing(NOTES)).toBe(true);
  });

  it("offer no Edit on an HTML file", () => {
    const { container } = render(<FileTabControls tileKey={BOARD} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("while editing show Done, which asks the editor to leave, and Unsaved while the text differs", () => {
    setTileFileEditing(NOTES, true);
    const { container } = render(
      <>
        <FileTabControls tileKey={NOTES} />
        <DoneAsks tileKey={NOTES} />
      </>,
    );
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByText("Unsaved")).toBeNull();
    act(() => setTileFileDirty(NOTES, true));
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(container.querySelector("[data-done-asks]")?.getAttribute("data-done-asks")).toBe("1");
    // Done only asks: the editor confirms a discard and turns the mode off itself.
    expect(isTileFileEditing(NOTES)).toBe(true);
  });

  it("go back to Edit once the editor leaves", () => {
    setTileFileEditing(NOTES, true);
    render(<FileTabControls tileKey={NOTES} />);
    act(() => setTileFileEditing(NOTES, false));
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
  });
});
