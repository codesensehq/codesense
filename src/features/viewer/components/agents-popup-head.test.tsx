// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import { fireEvent, render, screen } from "@/test-utils";
import { useRef } from "react";

import {
  AgentAsk,
  AgentHeadFace,
  AgentHeadStatus,
  PopupViewSwitch,
  usePopupViewKey,
} from "./agents-popup-head";

const isMac = () => /Mac/.test(navigator.platform);

describe("AgentAsk", () => {
  it("names the question the agent waits on as its ask", () => {
    render(<AgentAsk name="Worker" ask="Ship it?" />);
    expect(screen.getByRole("note", { name: "Worker asks" })).toHaveTextContent(
      "Waiting on you · Ship it?",
    );
  });

  it("without a question, shows nothing", () => {
    const { container } = render(<AgentAsk name="Worker" ask={null} />);
    expect(screen.queryByRole("note")).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });
});

describe("AgentHeadFace", () => {
  it("draws the agent's initials when it has no face, with its status mark", () => {
    const { container } = render(<AgentHeadFace name="Worker" mark="thinking" />);
    expect(container.querySelector(".ag-quick-send-face .ag-face")).toBeInTheDocument();
    expect(
      container.querySelector('.ag-quick-send-face [data-mark="thinking"]'),
    ).toBeInTheDocument();
  });

  it("without a mark, draws the face alone", () => {
    const { container } = render(<AgentHeadFace name="Worker" />);
    expect(container.querySelector(".ag-quick-send-face .ag-face")).toBeInTheDocument();
    expect(container.querySelector("[data-mark]")).toBeNull();
  });
});

describe("AgentHeadStatus", () => {
  it("names the agent's status and its workspace", () => {
    const { container } = render(<AgentHeadStatus statusWord="Working" workspace="Auth flow" />);
    expect(container.querySelector(".ag-quick-send-meta")).toHaveTextContent("Working · Auth flow");
  });

  it("without a workspace, shows only the status", () => {
    const { container } = render(<AgentHeadStatus statusWord="Ready" workspace={null} />);
    expect(container.querySelector(".ag-quick-send-meta")!.textContent).toBe("Ready");
  });

  it("marks the subagents running as part of the status", () => {
    render(<AgentHeadStatus statusWord="Working" subagents={3} workspace={null} />);
    expect(screen.getByRole("img", { name: "3 subagents running" })).toBeInTheDocument();
  });
});

describe("PopupViewSwitch", () => {
  it("draws Chat | CLI as icons with names and the ⌘I tooltip, the shown one pressed", () => {
    const onChange = vi.fn();
    render(<PopupViewSwitch shown="chat" onChange={onChange} />);
    const chat = screen.getByRole("button", { name: "Chat" });
    const cli = screen.getByRole("button", { name: "CLI" });
    expect(chat).toHaveAttribute("aria-pressed", "true");
    expect(cli).toHaveAttribute("aria-pressed", "false");
    // Icon-only: the names are labels, not text.
    expect(chat.textContent).toBe("");
    expect(chat.title).toMatch(/^Chat · .+I$/);
    expect(cli.title).toMatch(/^CLI · .+I$/);
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Chat",
      "CLI",
    ]);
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
