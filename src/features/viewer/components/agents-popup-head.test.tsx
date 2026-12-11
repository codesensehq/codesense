// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@/test-utils";
import { useRef } from "react";

import { PopupHead, usePopupViewKey } from "./agents-popup-head";

const isMac = () => /Mac/.test(navigator.platform);

describe("PopupHead", () => {
  it("names the agent, its status and its workspace, with the question it waits on above", () => {
    const { container } = render(
      <PopupHead
        name="Worker"
        statusWord="Working · 2 subagents"
        workspace="Auth flow"
        ask="Ship it?"
      />,
    );
    const ask = screen.getByRole("note", { name: "Worker asks" });
    expect(ask).toHaveTextContent("Ship it?");
    expect(container.querySelector(".ag-quick-send-name")).toHaveTextContent("Worker");
    expect(container.querySelector(".ag-quick-send-meta")).toHaveTextContent(
      "Working · 2 subagents · Auth flow",
    );
    // The question comes first, before the head.
    expect(ask.compareDocumentPosition(container.querySelector(".ag-quick-send-head")!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("without a workspace or a question, shows neither", () => {
    const { container } = render(<PopupHead name="Worker" statusWord="Ready" workspace={null} />);
    expect(screen.queryByRole("note")).toBeNull();
    expect(container.querySelector(".ag-quick-send-meta")!.textContent).toBe("Ready");
  });

  it("has no close button: a click outside or Escape closes the popover", () => {
    render(
      <PopupHead name="Worker" statusWord="Ready" workspace={null}>
        <button type="button">Open in CLI</button>
      </PopupHead>,
    );
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open in CLI"]);
  });

  it("draws the Chat | CLI switch before its actions: icons with names and the ⌘I tooltip", () => {
    const onChange = vi.fn();
    render(
      <PopupHead
        name="Worker"
        statusWord="Ready"
        workspace={null}
        view={{ shown: "chat", onChange }}
      >
        <button type="button">Open in CLI</button>
      </PopupHead>,
    );
    const chat = screen.getByRole("button", { name: "Chat" });
    const cli = screen.getByRole("button", { name: "CLI" });
    expect(chat).toHaveAttribute("aria-pressed", "true");
    expect(cli).toHaveAttribute("aria-pressed", "false");
    // Icon-only: the names are labels, not text.
    expect(chat.textContent).toBe("");
    expect(chat.title).toMatch(/^Chat · .+I$/);
    expect(cli.title).toMatch(/^CLI · .+I$/);
    expect(
      screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual(["Chat", "CLI", "Open in CLI"]);
    fireEvent.click(cli);
    expect(onChange).toHaveBeenCalledWith("cli");
  });
});

describe("usePopupViewKey", () => {
  function Popup({ onChange }: { onChange: (view: "chat" | "cli") => void }) {
    const ref = useRef<HTMLDivElement>(null);
    const view = { shown: "chat" as const, onChange };
    usePopupViewKey(ref, view);
    return (
      <div ref={ref} data-testid="popup">
        <textarea aria-label="composer" />
      </div>
    );
  }

  it("⌘I inside the popover flips its view, before the field under it sees the key", () => {
    const onChange = vi.fn();
    const outer = vi.fn();
    render(<Popup onChange={onChange} />);
    const box = screen.getByRole("textbox", { name: "composer" });
    box.addEventListener("keydown", outer);
    fireEvent.keyDown(box, { key: "i", code: "KeyI", metaKey: true, ctrlKey: !isMac() });
    expect(onChange).toHaveBeenCalledWith("cli");
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "i", code: "KeyI" });
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
