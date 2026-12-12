// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { NavContextMenu } from "./nav-context-menu";

// A dashboard folder is one file in the list, so its menu offers what a folder's chevron does:
// Show Contents, which reads Hide Contents once its files are listed.

function props(contents?: { expanded: boolean; onToggle: () => void }) {
  return {
    menu: { x: 0, y: 0, path: "/ctx/content/demo-board" },
    onClose: vi.fn(),
    actions: {
      menuInherited: false,
      menuFileGestures: true,
      menuNodeKind: "dir",
      newDirFromRow: vi.fn(),
      createNewIn: vi.fn(),
      menuScope: null,
      attachCanvas: null,
      canvasAttach: { open: vi.fn() },
      handleCreateCanvas: vi.fn(),
      handleCopyPath: vi.fn(),
      setMoveTarget: vi.fn(),
      setRenameTarget: vi.fn(),
      setDeleteTarget: vi.fn(),
    } as any,
    pins: {
      pinnable: false,
      pinKey: null,
      isTeamPinned: false,
      isPersonalPinned: false,
      teamKey: "acme:web",
      toggleTeamPin: vi.fn(),
      togglePersonalPin: vi.fn(),
      unpinPinnedRow: vi.fn(),
    },
    parent: {},
    contents,
  };
}

describe("NavContextMenu — Show Contents", () => {
  it("offers Show Contents on a folded dashboard folder, toggles it and closes the menu", () => {
    const onToggle = vi.fn();
    const p = props({ expanded: false, onToggle });
    render(<NavContextMenu {...p} />);
    expect(screen.queryByRole("menuitem", { name: "Hide Contents" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Show Contents" }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(p.onClose).toHaveBeenCalled();
  });

  it("reads Hide Contents once expanded", () => {
    render(<NavContextMenu {...props({ expanded: true, onToggle: vi.fn() })} />);
    expect(screen.getByRole("menuitem", { name: "Hide Contents" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Show Contents" })).toBeNull();
  });

  it("is not offered on any other row", () => {
    render(<NavContextMenu {...props()} />);
    expect(screen.queryByRole("menuitem", { name: /Contents/ })).toBeNull();
  });
});
