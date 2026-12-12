// SPDX-License-Identifier: MIT
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@/test-utils";

import {
  QuickSendPopover,
  type QuickSendProps,
} from "@/features/viewer/components/agents-quick-send";
import { closeQuickView, peekTeamFile } from "@/features/viewer/lib/quick-view-store";
import type { TerminalManager } from "@/shared/terminal/terminal-manager";
import { restorePlatform, setPlatform } from "@/test/platform";

vi.mock("@/shared/terminal/terminal-slot", () => ({
  TerminalSlot: ({ sessionId, mirror }: { sessionId: string; mirror?: boolean }) => (
    <div
      data-testid="quick-send-terminal"
      data-session={sessionId}
      data-mode={mirror ? "mirror" : "borrow"}
    />
  ),
}));

const AGENT = { kind: "agent", teamKey: "acme:backend", handle: "worker" } as const;

function setup(over: Partial<QuickSendProps> = {}) {
  const props: QuickSendProps = {
    agent: AGENT,
    name: "Worker",
    statusWord: "Ready",
    workspace: "Auth flow",
    sessionId: "sid-worker",
    onClose: vi.fn(),
    onShowInCli: vi.fn(),
    ...over,
  };
  render(<QuickSendPopover {...props} />);
  return props;
}

describe("QuickSendPopover", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    closeQuickView();
  });

  it("borrows the agent's live terminal when no tile shows it", () => {
    setup();
    const terminal = screen.getByTestId("quick-send-terminal");
    expect(terminal).toHaveAttribute("data-session", "sid-worker");
    expect(terminal).toHaveAttribute("data-mode", "borrow");
  });

  it("while a shown tile holds its terminal, shows it live here too, as a mirror", () => {
    const onScreen = {
      holdsVisible: () => true,
      watchShown: () => () => {},
    } as unknown as TerminalManager;
    setup({ manager: onScreen });
    expect(screen.getByTestId("quick-send-terminal")).toHaveAttribute("data-mode", "mirror");
    expect(screen.getByText(/Click the terminal to type to Worker/)).toBeInTheDocument();
  });

  it("is labelled as a quick view, and says where typing goes while the terminal is here", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "Quick view of Worker" })).toBeInTheDocument();
    expect(screen.getByText(/Click the terminal to type to Worker.*⌘W closes/)).toBeInTheDocument();
  });

  it.each(["Win32", "Linux x86_64"])(
    "on %s names no close chord, since only ⌘W closes it",
    (platform) => {
      setPlatform(platform);
      try {
        setup();
        expect(screen.getByText("Click the terminal to type to Worker")).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(/[⌘⌥⇧⌃↵↩]|Ctrl\+W/);
      } finally {
        restorePlatform();
      }
    },
  );

  it("keeps Go to tile and Close in the header before the terminal", () => {
    const props = setup({ nativeSubagents: 3 });
    const header = screen.getByRole("button", { name: "Go to tile" }).parentElement!;
    expect(header).toContainElement(screen.getByRole("button", { name: "Close (Esc)" }));
    expect(header.querySelector(".ag-face")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "3 subagents running" })).toBeInTheDocument();
    expect(
      header.compareDocumentPosition(screen.getByTestId("quick-send-terminal")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Go to tile" }));
    expect(props.onShowInCli).toHaveBeenCalledOnce();
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }));
    expect(props.onClose).toHaveBeenCalledWith(true);
  });

  it("changes the typing hint with terminal focus and leaves Escape to the CLI", () => {
    const props = setup();
    const terminal = screen.getByTestId("quick-send-terminal");
    terminal.tabIndex = 0;
    act(() => terminal.focus());
    expect(
      screen.getByText(/Typing to Worker · Esc goes to Worker · ⌘W closes/),
    ).toBeInTheDocument();
    fireEvent.keyDown(terminal, { key: "Escape" });
    expect(props.onClose).not.toHaveBeenCalled();
    act(() => screen.getByRole("button", { name: "Go to tile" }).focus());
    expect(screen.getByText(/Click the terminal to type to Worker/)).toBeInTheDocument();
  });

  it("⌘W anywhere in it closes it and asks for focus to return to the row", () => {
    const props = setup();
    const terminal = screen.getByTestId("quick-send-terminal");
    const key = new KeyboardEvent("keydown", {
      key: "w",
      code: "KeyW",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    terminal.dispatchEvent(key);
    expect(props.onClose).toHaveBeenCalledWith(true);
    expect(key.defaultPrevented).toBe(true);
  });

  it("⌘W is read by its letter, and by W's place only on a layout with no w", () => {
    const props = setup();
    const name = screen.getByText("Worker");
    // AZERTY's ⌘Z sits on W's place: undo, not ⌘W. Dvorak's ⌘, there is Settings.
    fireEvent.keyDown(name, { key: "z", code: "KeyW", metaKey: true });
    fireEvent.keyDown(name, { key: ",", code: "KeyW", metaKey: true });
    fireEvent.keyDown(name, { key: "W", code: "KeyW", metaKey: true, shiftKey: true });
    expect(props.onClose).not.toHaveBeenCalled();
    // Dvorak's w sits on the comma's place.
    fireEvent.keyDown(name, { key: "w", code: "KeyComma", metaKey: true });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    // A Cyrillic layout has no w: W's place, with its own letter there, is ⌘W.
    fireEvent.keyDown(name, { key: "ц", code: "KeyW", metaKey: true });
    expect(props.onClose).toHaveBeenCalledTimes(2);
  });

  it("a click on its name or header keeps focus inside it, where ⌘W still closes it", () => {
    const props = setup();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("tabindex", "-1");
    // What a click on the header text does: focus goes to the nearest focusable ancestor.
    dialog.focus();
    expect(dialog).toHaveFocus();
    fireEvent.keyDown(dialog, { key: "w", code: "KeyW", metaKey: true });
    expect(props.onClose).toHaveBeenCalledWith(true);
  });

  it("opens focused on itself while its live terminal waits for a click", () => {
    setup();
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("an agent with no live terminal says so, and its primary takes focus, before the switch", () => {
    setup({ sessionId: null });
    expect(screen.queryByTestId("quick-send-terminal")).toBeNull();
    expect(screen.getByText(/no live terminal/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go to tile" })).toHaveFocus();
    // Its frame is portalled into the body: unmount it rather than clearing the body.
    cleanup();
    setup({ sessionId: null, view: { shown: "cli", onChange: vi.fn() } });
    expect(screen.getByRole("button", { name: "Go to tile" })).toHaveFocus();
  });

  it("an agent whose machine is offline says that is why it has no live terminal", () => {
    setup({ sessionId: null, offlineMachine: "build-box" });
    expect(
      screen.getByText(
        "build-box is offline, so Worker's terminal can't be shown until it reconnects.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/no live terminal/)).toBeNull();
  });

  it("names the question it waits on as its ask", () => {
    setup({ ask: "Merge the branch?" });
    expect(screen.getByRole("note", { name: "Worker asks" })).toHaveTextContent(
      "Waiting on you · Merge the branch?",
    );
  });

  it("Escape on its own controls closes it and asks for focus to return to the row", () => {
    const props = setup();
    screen.getByRole("button", { name: "Go to tile" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledWith(true);
  });

  it("Escape outside it closes it too, unless something already took that Escape", () => {
    const props = setup();
    const taken = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    taken.preventDefault();
    document.body.dispatchEvent(taken);
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("a press outside it closes it without moving focus; a press inside does not", () => {
    const props = setup();
    fireEvent.pointerDown(screen.getByText("Worker"));
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body);
    expect(props.onClose).toHaveBeenCalledWith(false);
  });

  it("is the one thing the quick view shows: a file peeked in its place closes it", () => {
    const props = setup();
    expect(props.onClose).not.toHaveBeenCalled();
    act(() => void peekTeamFile("acme:backend", "/ctx/notes.md"));
    expect(props.onClose).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("an agent that ends while its terminal is here says it has no live terminal", () => {
    const props: QuickSendProps = {
      agent: AGENT,
      name: "Worker",
      statusWord: "Working",
      workspace: null,
      sessionId: "sid-worker",
      onClose: vi.fn(),
      onShowInCli: vi.fn(),
    };
    const view = render(<QuickSendPopover {...props} />);
    expect(screen.getByTestId("quick-send-terminal")).toBeInTheDocument();
    view.rerender(<QuickSendPopover {...props} statusWord="Ended" sessionId={null} />);
    expect(screen.getByText(/no live terminal/)).toBeInTheDocument();
    expect(screen.queryByTestId("quick-send-terminal")).toBeNull();
  });
});
