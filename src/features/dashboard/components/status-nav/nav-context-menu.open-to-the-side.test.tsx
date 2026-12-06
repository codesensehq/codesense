// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

// With tiles on, the left nav's file menu offers Open to the Side on a file that opens as a
// tile (an HTML or Markdown file of the team's content), as ⌥⌘\ does. Flag off, it never shows.

const tiles = vi.hoisted(() => ({ on: true }));
const side = vi.hoisted(() => ({ open: vi.fn((..._: unknown[]) => true) }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => tiles.on,
  fileTileKeyOf: (_team: string, path: string) =>
    path.endsWith(".md") ? `doc:acme:web/${path.split("/").pop()}` : null,
}));
vi.mock("@/features/viewer/lib/tile-menu-moves", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-menu-moves")>()),
  openToTheSide: side.open,
}));

import { NavContextMenu } from "./nav-context-menu";

const TEAM = "acme:web";

function props(path: string) {
  return {
    menu: { x: 0, y: 0, path },
    onClose: vi.fn(),
    actions: {
      menuInherited: false,
      menuFileGestures: true,
      menuNodeKind: "file",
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
      teamKey: TEAM,
      toggleTeamPin: vi.fn(),
      togglePersonalPin: vi.fn(),
      unpinPinnedRow: vi.fn(),
    },
    parent: {},
  };
}

const item = () => screen.queryByRole("menuitem", { name: /Open to the Side/ });

beforeEach(() => {
  tiles.on = true;
  side.open.mockClear();
});

describe("NavContextMenu — Open to the Side", () => {
  it("opens a tile file to the side and closes the menu", () => {
    const p = props("/orgs/acme/web/content/notes.md");
    render(<NavContextMenu {...p} />);
    fireEvent.click(item()!);
    expect(side.open).toHaveBeenCalledWith(TEAM, "doc:acme:web/notes.md");
    expect(p.onClose).toHaveBeenCalled();
  });

  it("is not offered on a file that opens no tile", () => {
    render(<NavContextMenu {...props("/orgs/acme/web/content/build.rs")} />);
    expect(item()).toBeNull();
  });

  it("is not offered with the tiles flag off", () => {
    tiles.on = false;
    render(<NavContextMenu {...props("/orgs/acme/web/content/notes.md")} />);
    expect(item()).toBeNull();
  });
});
