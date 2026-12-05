// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EMPTY_FILE_AREA } from "@/shared/stores/file-area-state";
import { useViewerStore } from "@/shared/stores/viewer-store";

const actions = vi.hoisted(() => ({
  setFileAreaSide: vi.fn(),
  resetFileAreaWidth: vi.fn(),
  closeFileArea: vi.fn(() => Promise.resolve()),
}));
vi.mock("./file-area", () => actions);

import { FileAreaMenuItems } from "./file-area-menu";

async function openMenu() {
  render(
    <DropdownMenu>
      <DropdownMenuTrigger>more</DropdownMenuTrigger>
      <DropdownMenuContent>
        <FileAreaMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  await userEvent.click(screen.getByText("more"));
}

describe("the file area's ⋯ rows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useViewerStore.setState({ fileArea: { ...EMPTY_FILE_AREA, tabs: ["a"], active: "a" } });
  });

  it("on the left offers Move to the right, which moves it", async () => {
    await openMenu();
    expect(screen.queryByText("Move to the left")).toBeNull();
    fireEvent.click(await screen.findByText("Move to the right"));
    expect(actions.setFileAreaSide).toHaveBeenCalledWith("right");
  });

  it("on the right offers Move to the left", async () => {
    useViewerStore.setState({
      fileArea: { ...EMPTY_FILE_AREA, tabs: ["a"], active: "a", side: "right" },
    });
    await openMenu();
    fireEvent.click(await screen.findByText("Move to the left"));
    expect(actions.setFileAreaSide).toHaveBeenCalledWith("left");
  });

  it("resets the width to 40% and closes the area", async () => {
    await openMenu();
    fireEvent.click(await screen.findByText("Reset width to 40%"));
    expect(actions.resetFileAreaWidth).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByText("more"));
    fireEvent.click(await screen.findByText("Close file area"));
    expect(actions.closeFileArea).toHaveBeenCalledTimes(1);
  });
});
