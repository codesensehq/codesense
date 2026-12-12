// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { render, screen } from "@/test-utils";
import { openRoleEditor } from "@/features/agents/stores/role-editor-store";
import { SessionRoleChips } from "./session-role-chips";

vi.mock("@/features/agents/stores/role-editor-store", () => ({ openRoleEditor: vi.fn() }));
vi.mock("@/shared/components/queue-role", () => ({
  QueueRole: ({ role }: { role: string }) => <span>{role}</span>,
}));
beforeEach(() => vi.clearAllMocks());

it.each(["{Enter}", " "])(
  "opens the role editor from the keyboard with %s without activating the agent row",
  async (key) => {
    const reveal = vi.fn();
    const user = userEvent.setup();
    render(
      <div onClick={reveal} onKeyDown={reveal}>
        <button type="button">Show agent</button>
        <SessionRoleChips
          holds={[
            {
              role: "reviewer",
              label: "Reviewer",
              teamKey: "acme:backend",
              instanceId: "session-a",
              generation: 1,
            },
          ]}
        />
      </div>,
    );
    const chip = screen.getByRole("button", { name: "reviewer" });
    chip.focus();
    await user.keyboard(key);
    expect(openRoleEditor).toHaveBeenCalledWith("acme:backend", "reviewer");
    expect(reveal).not.toHaveBeenCalled();
  },
);

const hold = (role: string) => ({
  role,
  label: role,
  instanceId: "s-1",
  generation: 1,
  teamKey: "acme:core",
});

it("shows every role a session holds, never cut to +N", () => {
  render(
    <SessionRoleChips holds={[hold("sprint-lead"), hold("build-lead"), hold("story-lead")]} />,
  );
  const chips = screen.getByTestId("agent-holds");
  for (const role of ["sprint-lead", "build-lead", "story-lead"]) {
    expect(chips).toHaveTextContent(role);
  }
  expect(chips).not.toHaveTextContent(/\+\d/);
  expect(chips.querySelectorAll("button")).toHaveLength(3);
});

it("draws nothing for a session that holds no role", () => {
  const { container } = render(<SessionRoleChips holds={[]} />);
  expect(container).toBeEmptyDOMElement();
});
