// SPDX-License-Identifier: MIT
/**
 * A tile bar's Chat | CLI flip: one icon, the view the tab is not showing, in the same place in
 * both views; the chat's unread count on it in the CLI, the CLI's held dot and needs ring on it
 * in the chat. Its test id names the view it goes to.
 */
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { fireEvent, render, screen } from "@/test-utils";

import { ChatCliFlip, type ChatCliMode } from "./chat-cli-switch";

type Props = Partial<React.ComponentProps<typeof ChatCliFlip>>;

function Harness({ initial = "cli", ...over }: Props & { initial?: ChatCliMode }) {
  const [mode, setMode] = useState<ChatCliMode>(initial);
  return (
    <ChatCliFlip
      tabId="t1"
      mode={mode}
      onChange={(next) => setMode(next)}
      unread={0}
      heldLines={0}
      needs={null}
      shortcut="⌘I"
      {...over}
    />
  );
}

describe("ChatCliFlip", () => {
  it("shows only the other view's icon, and flips in place", () => {
    render(<Harness />);
    const at = screen.getByTestId("chat-cli-flip-t1");
    expect(screen.getAllByRole("button")).toHaveLength(1);
    const toChat = screen.getByTestId("chat-cli-switch-t1-chat");
    expect(toChat).toHaveAccessibleName("Show chat");
    expect(toChat).toHaveAttribute("title", "Show chat (⌘I)");
    fireEvent.click(toChat);
    expect(screen.getByTestId("chat-cli-flip-t1")).toBe(at);
    expect(at).toHaveAttribute("data-view", "chat");
    expect(screen.queryByTestId("chat-cli-switch-t1-chat")).toBeNull();
    expect(screen.getByTestId("chat-cli-switch-t1-cli")).toHaveAccessibleName("Show CLI");
  });

  it("carries the chat's unread count in the CLI", () => {
    render(<Harness unread={3} unreadDetail="3 messages" />);
    const toChat = screen.getByRole("button");
    expect(toChat).toHaveAccessibleName("Show chat, 3 unread");
    expect(toChat.textContent).toBe("3");
    expect(toChat.title).toBe("Show chat, 3 unread (⌘I). 3 messages");
  });

  it("in the chat shows the CLI's held lines as a dot, and its needs as a ring", () => {
    const view = render(<Harness initial="chat" heldLines={12} />);
    expect(screen.getByRole("button")).toHaveAccessibleName("Show CLI, 12 new lines");
    expect(screen.getByRole("button").querySelector("[data-held-dot]")).not.toBeNull();
    view.rerender(<Harness initial="chat" needs="permission" />);
    expect(screen.getByRole("button")).toHaveAccessibleName("Show CLI, input needed");
    expect(screen.getByRole("button")).toHaveAttribute("data-needs", "true");
  });

  it("takes no choice while disabled, saying why", () => {
    render(<Harness disabledReason="Not now" />);
    const toChat = screen.getByRole("button");
    expect(toChat).toBeDisabled();
    expect(toChat.title).toBe("Show chat (⌘I). Not now");
  });
});
