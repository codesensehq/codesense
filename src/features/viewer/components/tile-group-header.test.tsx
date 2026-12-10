// SPDX-License-Identifier: MIT
/**
 * A tile group's header (SV-TW-331): the group's readable name, –, the one expand / restore as
 * the box icon in both states, and ×; the name renames in place. The tab bar under it draws none
 * of these, and forwards a Rename group… request to the header.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { requestTabRename } from "@/features/viewer/lib/terminal-tab-keys";
import { groupRequestIdOf } from "@/features/viewer/lib/tile-group-names";

import { TileGroupHeader } from "./tile-group-header";
import { TileTabBar, type TileTab } from "./tile-tab-bar";

const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("TileGroupHeader", () => {
  it("draws the name, then –, the box and ×, in that order", () => {
    const onMinimize = vi.fn();
    const onMaximize = vi.fn();
    const onClose = vi.fn();
    render(
      <TileGroupHeader
        name="Calm Fox"
        onMinimize={onMinimize}
        onMaximize={onMaximize}
        onClose={onClose}
      />,
    );
    expect(screen.getByRole("toolbar", { name: "Calm Fox group" })).toBeTruthy();
    expect(screen.getByTestId("tile-group-header-name").textContent).toBe("Calm Fox");
    const buttons = ["Minimize tile group", "Maximize tile group", "Close tile group"].map(button);
    const order = buttons.map((b) => b.compareDocumentPosition(buttons[0]!));
    expect(order.slice(1).every((o) => o & Node.DOCUMENT_POSITION_PRECEDING)).toBe(true);
    fireEvent.click(buttons[0]!);
    fireEvent.click(buttons[1]!);
    fireEvent.click(buttons[2]!);
    expect(onMinimize).toHaveBeenCalledOnce();
    expect(onMaximize).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("has exactly one expand control, the box icon whether expanded or not", () => {
    const { rerender } = render(<TileGroupHeader name="Plans" onMaximize={vi.fn()} />);
    const expand = button("Maximize tile group");
    expect(screen.getAllByRole("button", { name: /tile group$/ })).toHaveLength(1);
    expect(expand.getAttribute("aria-pressed")).toBe("false");
    expect(expand.querySelector("svg.lucide-maximize")).toBeTruthy();
    expect(expand.querySelector("svg.lucide-maximize-2")).toBeNull();
    rerender(<TileGroupHeader name="Plans" onMaximize={vi.fn()} maximized />);
    const restore = button("Restore tile group");
    expect(restore.getAttribute("aria-pressed")).toBe("true");
    expect(restore.querySelector("svg.lucide-maximize")).toBeTruthy();
    expect(restore.querySelector("svg.lucide-minimize-2")).toBeNull();
    expect(screen.queryByRole("button", { name: "Maximize tile group" })).toBeNull();
  });

  it("disables – for the only group and the box with nothing else to hide, never dropping them", () => {
    const onMinimize = vi.fn();
    const onMaximize = vi.fn();
    render(
      <TileGroupHeader
        name="Plans"
        onMinimize={onMinimize}
        canMinimize={false}
        onMaximize={onMaximize}
        canMaximize={false}
      />,
    );
    const minimize = button("Minimize tile group");
    const expand = button("Maximize tile group");
    expect(minimize).toBeDisabled();
    expect(minimize.getAttribute("title")).toBe("The only group stays shown");
    expect(expand).toBeDisabled();
    expect(expand.getAttribute("title")).toBe("Nothing else to hide");
    fireEvent.click(minimize);
    fireEvent.click(expand);
    expect(onMinimize).not.toHaveBeenCalled();
    expect(onMaximize).not.toHaveBeenCalled();
  });

  it("draws no –, box or × without their handlers, and a custom close in ×'s place", () => {
    render(<TileGroupHeader name="Plans" close={<button type="button">Own close</button>} />);
    expect(screen.queryByRole("button", { name: /tile group$/ })).toBeNull();
    expect(button("Own close")).toBeTruthy();
  });

  it("renames in place on a double-click of the name: Return keeps it, an empty name asks for the default, Esc leaves it", async () => {
    const onRename = vi.fn(() => null);
    render(<TileGroupHeader name="Calm Fox" onRename={onRename} />);
    fireEvent.doubleClick(screen.getByTestId("tile-group-header-name"));
    const field = () => screen.getByRole("textbox", { name: "Group name" }) as HTMLInputElement;
    expect(field().value).toBe("Calm Fox");
    fireEvent.change(field(), { target: { value: "Plans" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(onRename).toHaveBeenCalledExactlyOnceWith("Plans");
    expect(screen.queryByRole("textbox", { name: "Group name" })).toBeNull();
    fireEvent.doubleClick(screen.getByTestId("tile-group-header-name"));
    fireEvent.change(field(), { target: { value: "" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(onRename).toHaveBeenLastCalledWith("");
    fireEvent.doubleClick(screen.getByTestId("tile-group-header-name"));
    fireEvent.change(field(), { target: { value: "Other" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(onRename).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("textbox", { name: "Group name" })).toBeNull();
  });

  it("a refused name stays open and says why", async () => {
    render(
      <TileGroupHeader name="Calm Fox" onRename={() => "another group is already named Plans"} />,
    );
    fireEvent.doubleClick(screen.getByTestId("tile-group-header-name"));
    const field = screen.getByRole("textbox", { name: "Group name" });
    fireEvent.change(field, { target: { value: "Plans" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByText("another group is already named Plans")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Group name" })).toBeTruthy();
  });

  it("opens its edit from outside (`editing`) and says when it ends", async () => {
    const onEditingChange = vi.fn();
    render(
      <TileGroupHeader
        name="Calm Fox"
        onRename={() => null}
        editing
        onEditingChange={onEditingChange}
      />,
    );
    const field = screen.getByRole("textbox", { name: "Group name" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onEditingChange).toHaveBeenCalledWith(false);
  });
});

describe("TileTabBar under a group header", () => {
  const DOC: TileTab = { key: "doc:acme:core/plan.md", kind: "file", name: "plan.md" };
  const SHELL: TileTab = { key: "term:acme:core/shell-1", kind: "shell", name: "zsh" };

  it("draws no –, box or ×: × closes the active tab, and the tile's ⋯ stays", () => {
    const onClose = vi.fn();
    render(
      <TileTabBar
        tabs={[DOC, SHELL]}
        activeKey={DOC.key}
        onSelect={vi.fn()}
        onClose={onClose}
        tileMenu={<div role="menuitem">Own</div>}
      />,
    );
    expect(screen.queryByRole("button", { name: /tile group$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Minimize/ })).toBeNull();
    fireEvent.click(button(/^Close plan\.md/));
    expect(onClose).toHaveBeenCalledWith(DOC.key);
    expect(button(/^More for/)).toBeTruthy();
  });

  it("forwards a Rename group… request for its group to the header", async () => {
    const onRenameGroupRequest = vi.fn();
    render(
      <TileTabBar
        tabs={[DOC]}
        activeKey={DOC.key}
        onSelect={vi.fn()}
        onClose={vi.fn()}
        groupRequestId={groupRequestIdOf("c1")}
        onRenameGroupRequest={onRenameGroupRequest}
      />,
    );
    act(() => requestTabRename(groupRequestIdOf("c1")));
    expect(onRenameGroupRequest).toHaveBeenCalledOnce();
    // Another group's request is not this bar's.
    act(() => requestTabRename(groupRequestIdOf("c2")));
    expect(onRenameGroupRequest).toHaveBeenCalledOnce();
  });
});

describe("TileGroupHeader as the group's drag handle", () => {
  const grip = () => screen.queryByRole("img", { name: "Drag to move this group" });

  it("draws no grip and drags nothing without onDragPress", () => {
    render(<TileGroupHeader name="Calm Fox" onClose={vi.fn()} />);
    expect(grip()).toBeNull();
  });

  it("draws the grip first, named and titled, with the grab cursor", () => {
    render(<TileGroupHeader name="Calm Fox" onDragPress={vi.fn()} />);
    const shown = grip()!;
    expect(shown.getAttribute("title")).toBe("Drag to move this group");
    expect(shown.className).toContain("cursor-grab");
    expect(screen.getByTestId("tile-group-header-name").className).toContain("cursor-grab");
    const header = screen.getByTestId("tile-group-header");
    expect(header.firstElementChild).toBe(shown);
  });

  it("a primary press on the grip, the name or the header's empty part starts the drag", () => {
    const onDragPress = vi.fn();
    render(<TileGroupHeader name="Calm Fox" onDragPress={onDragPress} />);
    fireEvent.pointerDown(grip()!, { button: 0 });
    fireEvent.pointerDown(screen.getByTestId("tile-group-header-name"), { button: 0 });
    fireEvent.pointerDown(screen.getByTestId("tile-group-header"), { button: 0 });
    expect(onDragPress).toHaveBeenCalledTimes(3);
    // A secondary press is the context menu's.
    fireEvent.pointerDown(grip()!, { button: 2 });
    expect(onDragPress).toHaveBeenCalledTimes(3);
  });

  it("a press that starts the drag selects no text; a press on a control keeps its default", () => {
    render(<TileGroupHeader name="Calm Fox" onDragPress={vi.fn()} onClose={vi.fn()} />);
    const header = screen.getByTestId("tile-group-header");
    expect(header.className).toContain("select-none");
    // fireEvent returns false when the handler called preventDefault.
    expect(fireEvent.pointerDown(screen.getByTestId("tile-group-header-name"), { button: 0 })).toBe(
      false,
    );
    expect(fireEvent.pointerDown(header, { button: 0 })).toBe(false);
    expect(fireEvent.pointerDown(button("Close tile group"), { button: 0 })).toBe(true);
    expect(fireEvent.pointerDown(header, { button: 2 })).toBe(true);
  });

  it("a press on a header button or the ⋯ menu does not start it", () => {
    const onDragPress = vi.fn();
    render(
      <TileGroupHeader
        name="Calm Fox"
        onDragPress={onDragPress}
        onMinimize={vi.fn()}
        onMaximize={vi.fn()}
        onClose={vi.fn()}
        menu={<div>Row</div>}
      />,
    );
    for (const name of [
      "Minimize tile group",
      "Maximize tile group",
      "Close tile group",
      "More for Calm Fox",
    ])
      fireEvent.pointerDown(button(name), { button: 0 });
    expect(onDragPress).not.toHaveBeenCalled();
  });

  it("while the name is being edited, no grip and no drag; a double-click still renames", () => {
    const onDragPress = vi.fn();
    render(<TileGroupHeader name="Calm Fox" onRename={() => null} onDragPress={onDragPress} />);
    fireEvent.doubleClick(screen.getByTestId("tile-group-header-name"));
    const field = screen.getByRole("textbox", { name: "Group name" });
    expect(grip()).toBeNull();
    fireEvent.pointerDown(field, { button: 0 });
    fireEvent.pointerDown(screen.getByTestId("tile-group-header"), { button: 0 });
    expect(onDragPress).not.toHaveBeenCalled();
  });
});
