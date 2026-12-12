// SPDX-License-Identifier: MIT
/**
 * A panel's menu rows, in either Radix menu: its modes as a radio group set through the panel
 * behaviour module, then full screen (only while the right area has a workspace) and show or hide.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CONTEXT_MENU_KIT,
  DROPDOWN_MENU_KIT,
  type IdentityMenuKit,
} from "@/features/viewer/components/agent-identity-menus";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { getPanelFullscreen, getPanelMode } from "@/shared/stores/panel-behaviour";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { PanelMenuItems } from "./panel-menu-items";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));

const MENUS: Record<string, (panel: "right" | "bottom", kit: IdentityMenuKit) => void> = {
  "context menu": (panel, kit) => {
    render(
      <ContextMenu>
        <ContextMenuTrigger>
          <div>target</div>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <PanelMenuItems panel={panel} kit={kit} />
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByText("target"));
  },
  "dropdown menu": (panel, kit) => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>target</DropdownMenuTrigger>
        <DropdownMenuContent>
          <PanelMenuItems panel={panel} kit={kit} />
        </DropdownMenuContent>
      </DropdownMenu>,
    );
  },
};
const KITS = { "context menu": CONTEXT_MENU_KIT, "dropdown menu": DROPDOWN_MENU_KIT };

const bindRight = () => useSlotAreas.setState({ bindings: { right: "ws" as never } });

beforeEach(() => {
  useViewerStore.setState((s) => ({
    rightPaneOpen: true,
    settings: { ...s.settings, panels: undefined },
  }));
});
afterEach(() => {
  cleanup();
  useSlotAreas.setState({ bindings: {} });
});

describe.each(Object.keys(MENUS))("PanelMenuItems in a %s", (name) => {
  const open = (panel: "right" | "bottom" = "right") => MENUS[name]!(panel, KITS[name as never]);

  it("lists the panel's modes, the saved one checked, and sets the other through the module", () => {
    open();
    const push = screen.getByRole("menuitemradio", { name: /Pushes main aside/ });
    const over = screen.getByRole("menuitemradio", { name: /Opens over main/ });
    expect(push).toHaveAttribute("aria-checked", "true");
    fireEvent.click(over);
    expect(getPanelMode("right")).toBe("over");
  });

  it("offers full screen only while the right area has a workspace, and sets it", () => {
    open();
    expect(screen.queryByRole("menuitem", { name: /Full screen/ })).toBeNull();
    cleanup();
    bindRight();
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: /Full screen/ }));
    expect(getPanelFullscreen("right")).toBe(true);
  });

  it("shows or hides the right area", () => {
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: /Hide right area/ }));
    expect(useViewerStore.getState().rightPaneOpen).toBe(false);
  });

  it("has one row past the modes for the bottom: its full screen, and back", () => {
    open("bottom");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
    fireEvent.click(screen.getByRole("menuitem", { name: /Full screen/ }));
    expect(useViewerStore.getState().layoutMode).toBe("console");
  });
});
