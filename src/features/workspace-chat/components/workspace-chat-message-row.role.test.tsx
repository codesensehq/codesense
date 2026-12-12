// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import type { WorkspaceChatMessage } from "@/tauri/commands";
import { WorkspaceChatMessageRow } from "./workspace-chat-message-row";

function row(overrides: Partial<WorkspaceChatMessage>) {
  return render(
    <WorkspaceChatMessageRow
      message={{
        messageId: 3,
        workspaceId: "story:ws-1",
        from: "agent-a",
        fromName: "agent a",
        createdAtMs: 1_700_000_000_000,
        text: "On it",
        kind: "chat",
        ...overrides,
      }}
      isLead
      isHuman={false}
      avatarGlyph="A"
      roleColour="#888"
    />,
  );
}

describe("a message a role spoke", () => {
  it("shows the role's name, a role chip, and who holds it on hover", () => {
    row({
      fromName: "Coordinator · Ada",
      fromRole: "coordinator",
      roleHolder: { session: "claude-7", build: "claude@abc123" },
    });
    const name = screen.getByTestId("workspace-chat-role-name");
    expect(name).toHaveTextContent("Coordinator · Ada");
    expect(name).toHaveAttribute("title", "held by claude-7 · build claude@abc123");
    expect(screen.getByTestId("workspace-chat-role-chip")).toHaveTextContent("role");
  });

  it("leaves the build out of the hover when the holder's is not known", () => {
    row({ fromName: "Coordinator", fromRole: "coordinator", roleHolder: { session: "claude-7" } });
    expect(screen.getByTestId("workspace-chat-role-name")).toHaveAttribute(
      "title",
      "held by claude-7",
    );
  });

  it("shows no chip and no hover for a session's own post", () => {
    row({});
    expect(screen.queryByTestId("workspace-chat-role-chip")).toBeNull();
    expect(screen.queryByTestId("workspace-chat-role-name")).toBeNull();
  });
});
