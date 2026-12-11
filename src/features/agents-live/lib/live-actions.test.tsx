// SPDX-License-Identifier: MIT
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAllAgentRowsStore } from "@/features/agents/lib/agent-names";
import { RowMenu } from "@/features/viewer/components/agent-row-menu";
import type { IdentityMenuKit } from "@/features/viewer/components/agent-identity-menus";
import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import type { AgentSessionRow } from "@/tauri/commands";

import { LIVE_ACTIONS } from "./live-actions";

vi.mock("@/shared/lib/interrupt-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/interrupt-agent")>()),
  interruptAgent: vi.fn(),
}));
const here = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/viewer/lib/open-session-here", () => ({ openChatHere: here.open }));
vi.mock("@/features/viewer/lib/agent-inbox-actions", () => ({
  useAgentChatEligible: () => true,
}));

const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
const kit = {
  Sub: Pass,
  SubTrigger: Pass,
  SubContent: Pass,
  RadioGroup: Pass,
  RadioItem: Pass,
  Separator: () => <hr />,
  Label: Pass,
  Shortcut: () => null,
  Item: ({ children, onSelect, disabled }) => (
    <button role="menuitem" disabled={disabled} onClick={onSelect}>
      {children}
    </button>
  ),
} as IdentityMenuKit;

const row = {
  sessionId: "s1",
  alive: true,
  hasAgent: true,
  kind: "dashboard-launched",
  handle: "h",
  machineId: null,
  launchedBy: "lead",
  agentRevision: "builtin/claude@1",
} as unknown as AgentSessionRow;
const node = { row, story: null, workspace: null, children: [] } as unknown as AgentTreeNode;

/** A row's menu as Live builds it: no `onHideTab`, no `onTogglePin`. */
function liveMenu(hasTab: boolean) {
  const noop = () => {};
  render(
    <RowMenu
      kit={kit}
      node={node}
      rowTeam="o/t"
      label="Ann"
      choice={undefined}
      holds={[]}
      hasTab={hasTab}
      headless={false}
      offlineMachine={null}
      viaName="Lead"
      pinLabel="Pin"
      pinHint="Pin it"
      onQuickView={noop}
      onReveal={noop}
      onSelectHandle={noop}
      onMessage={noop}
      onOpenInbox={noop}
      onOpenStory={noop}
      onLaunchUnder={noop}
      onShowInManagement={noop}
      onStop={noop}
    />,
  );
  return screen.getAllByRole("menuitem").map((el) => el.textContent);
}

beforeEach(() =>
  useAllAgentRowsStore.setState({
    rows: [{ key: "builtin/claude", runtime: "claude" }] as never,
    error: null,
  }),
);
afterEach(cleanup);

describe("Live offers every dock row action", () => {
  let labels: (string | null)[] = [];
  beforeEach(() => {
    labels = [...liveMenu(true), ...(cleanup(), liveMenu(false))];
  });

  it.each(LIVE_ACTIONS.filter((a) => "menuItem" in a))("$action is a menu item", (entry) => {
    expect(labels).toContain((entry as { menuItem: string }).menuItem);
  });

  it.each(LIVE_ACTIONS.filter((a) => "dropped" in a))("$action is dropped", (entry) => {
    expect(labels).not.toContain(entry.action);
    expect(labels).not.toContain("Pin");
  });
});

describe("Open chat here", () => {
  it("is offered for a live session and opens it here by its handle", () => {
    expect(liveMenu(true)).toContain("Open chat here");
    screen.getByText("Open chat here").click();
    expect(here.open).toHaveBeenCalledWith("h");
  });
});
