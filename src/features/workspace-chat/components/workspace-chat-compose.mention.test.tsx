// SPDX-License-Identifier: MIT
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";
import { WorkspaceChatCompose } from "./workspace-chat-compose";

const mentions = {
  roles: [
    { id: "coordinator", name: "Coordinator" },
    { id: "qa", name: "QA lead" },
  ],
  sessions: [
    { handle: "s-1", name: "coordinator" },
    { handle: "s-2", name: "dev" },
  ],
};

function Harness({ onSend = async () => {} }: { onSend?: () => Promise<void> }) {
  const [text, setText] = useState("");
  return (
    <WorkspaceChatCompose
      draft={{ text, setText }}
      displayName="Ada"
      sending={false}
      error={null}
      onDismissError={() => {}}
      onSend={onSend}
      mentions={mentions}
    />
  );
}

const box = () => screen.getByLabelText("Compose message") as HTMLTextAreaElement;
const labels = () => screen.getAllByRole("option").map((o) => o.firstElementChild?.textContent);

function type(value: string) {
  fireEvent.change(box(), { target: { value, selectionStart: value.length } });
  box().setSelectionRange(value.length, value.length);
  fireEvent.select(box());
}

describe("the @ list in the chat composer", () => {
  it("lists the repo's roles first, then the sessions, with a clash labelled", () => {
    render(<Harness />);
    type("@");
    expect(labels()).toEqual(["Coordinator", "QA lead", "coordinator (session)", "dev"]);
  });

  it("narrows as the name is typed and writes the chosen name", () => {
    render(<Harness />);
    type("hi @qa");
    expect(labels()).toEqual(["QA lead"]);
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue("hi @QA lead ");
  });

  it("writes @session: for a session a role shares its name with", () => {
    render(<Harness />);
    type("@coord");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue("@session:coordinator ");
  });

  it("does not send while the list is open, and sends once it is closed", () => {
    const onSend = vi.fn(async () => {});
    render(<Harness onSend={onSend} />);
    type("@dev");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("@dev", undefined);
  });
});
