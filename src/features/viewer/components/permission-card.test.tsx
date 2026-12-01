// SPDX-License-Identifier: MIT
/**
 * The permission card and an agent cell's stack of them: the runtime's own choices behind the
 * peek, one keystroke per choice written to the asking agent's PTY and none for an ask that
 * already cleared, the cell's asks oldest first with "+N more", and a card that clears resolving
 * in place with what its clearing says. With the tiles flag off nothing mounts.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";

const h = vi.hoisted(() => ({ tiles: true, writes: [] as [string, string][] }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  getTilesEnabled: vi.fn(async () => h.tiles),
  writePty: vi.fn(async (sessionId: string, data: string) => {
    h.writes.push([sessionId, data]);
  }),
}));

import asks from "@/features/inbox/lib/fixtures/permission-asks.json";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { ClaudeHookEvent } from "@/shared/lib/agent-state";
import type { PermissionAsk } from "@/shared/lib/permission-ask";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { resetAgentTileViewsForTests, storedAgentTileView } from "../stores/agent-tile-view";
import { AskCard, usePermissionStackSlot } from "./permission-card";

const TEAM = "acme:default";
const LEAD = "agent:acme:default/lead";
const DESIGN = "agent:acme:default/design";
const UX = "agent:acme:default/ux";
const SHELL = "shell-1";
const at = (minute: number) => new Date(2026, 10, 30, 14, minute).getTime();

const BASH = asks.bash as PermissionAsk;
const EDIT = asks.edit as PermissionAsk;
const editAt = { ...EDIT, at_ms: at(1) };
const bashAt = { ...BASH, at_ms: at(2) };

const row = (name: string, sessionId: string | null): SessionListRow =>
  ({
    handle: `_worker/acme/default/${name}`,
    sessionId,
    state: sessionId ? "running" : "exited",
  }) as SessionListRow;

function cell(keys: string[], active: string) {
  useTileCellTabs.setState({ byTeam: { [TEAM]: new Map([["cell-1", { keys, active }]]) } });
}

function hook(sessionId: string, event: ClaudeHookEvent, ask?: PermissionAsk) {
  act(() =>
    useAgentStateStore
      .getState()
      .recordAsk(sessionId, { kind: "hook", event, ...(ask ? { ask } : {}) }),
  );
}

function Slot({ tileKey }: { tileKey: string }) {
  return <>{usePermissionStackSlot(tileKey, TEAM)}</>;
}

const flagRead = () => act(async () => {});

afterEach(cleanup);

beforeEach(() => {
  h.tiles = true;
  h.writes = [];
  resetTilesEnabledForTests();
  resetAgentTileViewsForTests();
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    askBySession: {},
  });
  useAgentListProjectionStore.setState({ sessions: [] });
  useInboxSessionsStore.setState({
    sessions: [row("lead", "sid-lead"), row("design", "sid-design"), row("ux", "sid-ux")],
  });
  cell([LEAD, DESIGN, UX], LEAD);
});

describe("the permission card", () => {
  const card = (ask: PermissionAsk | null) =>
    render(
      <AskCard
        entry={{ name: "design", ask: ask as PermissionAsk }}
        onAnswer={() => {}}
        onOpenCli={() => {}}
      />,
    );

  it("mirrors the runtime's choices, after the peek region in reading and focus order", async () => {
    card(editAt);
    const region = screen.getByRole("region", { name: "What design wants to change" });
    expect(region.textContent).toBe("-hello+goodbye");
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual([
      "Allow once",
      "Allow for this session",
      "No, tell it what to do",
      "Open its CLI",
    ]);
    expect(screen.getByText("/tmp/claude-hook-capture/notes.txt").tagName).toBe("CODE");
    await userEvent.tab();
    expect(document.activeElement).toBe(region);
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe("Allow once");
  });

  it("shows a command in a region of what it wants to run", () => {
    card(bashAt);
    expect(screen.getByRole("region", { name: "What design wants to run" }).textContent).toBe(
      "touch created.txt",
    );
    expect(screen.getByText(/asks to run/)).toBeTruthy();
    expect(screen.getByText("· 14:02")).toBeTruthy();
  });

  it("shows the first 6 diff lines and how many more", () => {
    const text = Array.from({ length: 44 }, (_, i) => `+${i}`).join("\n");
    card({ ...editAt, preview: { ...editAt.preview, text, lines: 44 } });
    expect(screen.getByRole("region").children).toHaveLength(7);
    expect(screen.getByText("+38 more lines")).toBeTruthy();
  });

  it.each([
    ["a Codex ask", { ...bashAt, runtime: "codex" }],
    [
      "a command cut at 400 characters",
      { ...bashAt, preview: { ...bashAt.preview, text: "x".repeat(401) } },
    ],
    ["an ask with no choices", { ...bashAt, choices: [] }],
  ])("offers only Open its CLI for %s", (_name, ask) => {
    card(ask as PermissionAsk);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open its CLI"]);
  });

  it("says a command was cut", () => {
    card({ ...bashAt, preview: { ...bashAt.preview, text: "x".repeat(401) } });
    expect(screen.getByText("Cut at 400 characters")).toBeTruthy();
  });
});

describe("an agent cell's permission stack", () => {
  it("answers each choice with exactly its keystroke on the asking agent's PTY", async () => {
    for (const choice of EDIT.choices) {
      useAgentStateStore.setState({ askBySession: {} });
      h.writes = [];
      const view = render(<Slot tileKey={LEAD} />);
      await flagRead();
      hook("sid-design", "PermissionRequest", editAt);
      await userEvent.click(screen.getByRole("button", { name: choice.label }));
      expect(h.writes).toEqual([["sid-design", choice.keys]]);
      expect(screen.getByTestId("permission-resolved").textContent).toMatch(
        /^design asked to edit notes\.txt\. Answered here · \d\d:\d\d$/,
      );
      expect(screen.queryByRole("button", { name: choice.label })).toBeNull();
      view.unmount();
    }
  });

  it("writes nothing for an ask that already cleared", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    const allow = screen.getByRole("button", { name: "Allow once" });
    // The CLI answered between the card's last render and the click.
    useAgentStateStore.getState().recordAsk("sid-design", { kind: "hook", event: "PostToolUse" });
    await userEvent.click(allow);
    expect(h.writes).toEqual([]);
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("stacks the cell's asks oldest first, naming each agent and its time, with +N more", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-ux", "PermissionRequest", bashAt);
    hook("sid-design", "PermissionRequest", editAt);
    const cards = screen.getAllByTestId("permission-card");
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toMatch(
      /^design asks to edit \/tmp\/claude-hook-capture\/notes\.txt · 14:01/,
    );
    const more = screen.getByRole("button", { name: /\+1 more/ });
    expect(more.textContent).toBe("+1 more: ux asks to run touch created.txt ▾");
    await userEvent.click(more);
    expect(screen.getAllByTestId("permission-card").map((c) => c.textContent?.slice(0, 2))).toEqual(
      ["de", "ux"],
    );
  });

  it("shows the next ask in place once one is answered", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-ux", "PermissionRequest", bashAt);
    await userEvent.click(screen.getByRole("button", { name: "Allow once" }));
    expect(h.writes).toEqual([["sid-design", "1"]]);
    const [next] = screen.getAllByTestId("permission-card");
    expect(next.textContent).toMatch(/^ux asks to run/);
    expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
  });

  it.each<[ClaudeHookEvent, string]>([
    ["PostToolUse", "Allowed in its CLI"],
    ["Stop", "Answered in its CLI"],
    ["UserPromptSubmit", "Answered in its CLI"],
  ])("resolves an ask %s clears in place, with no buttons", async (event, outcome) => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-design", event);
    expect(screen.queryByTestId("permission-card")).toBeNull();
    expect(screen.getByTestId("permission-resolved").textContent).toMatch(
      new RegExp(`^design asked to edit notes\\.txt\\. ${outcome} · \\d\\d:\\d\\d$`),
    );
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("drops the card of an agent that exits, with no line", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    act(() =>
      useAgentStateStore
        .getState()
        .recordPtyExit("sid-design", { code: 0, signal: null, requested: false }),
    );
    expect(screen.queryByTestId("permission-stack")).toBeNull();
  });

  it("shows no ask for a tab with no running session", async () => {
    useInboxSessionsStore.setState({ sessions: [row("lead", "sid-lead"), row("design", null)] });
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    expect(screen.queryByTestId("permission-card")).toBeNull();
  });

  it("shows no stack in a tab its cell does not show, nor in a cell showing a shell", async () => {
    render(<Slot tileKey={DESIGN} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    expect(screen.queryByTestId("permission-stack")).toBeNull();
    act(() => cell([SHELL, DESIGN], SHELL));
    expect(screen.queryByTestId("permission-stack")).toBeNull();
  });

  it("opens the asking agent's CLI, showing its tab", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    await userEvent.click(screen.getByRole("button", { name: "Open its CLI" }));
    expect(useTileCellTabs.getState().byTeam[TEAM].get("cell-1")?.active).toBe(DESIGN);
    expect(storedAgentTileView(DESIGN)).toBe("cli");
    expect(h.writes).toEqual([]);
  });

  it("mounts nothing with the tiles flag off, while the ask is still carried", async () => {
    h.tiles = false;
    const view = render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    expect(view.container.innerHTML).toBe("");
    expect(useAgentStateStore.getState().askBySession["sid-design"]?.ask).toEqual(editAt);
  });
});
