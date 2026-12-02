// SPDX-License-Identifier: MIT
/**
 * The permission card and an agent cell's stack of them: the runtime's own choices behind the
 * peek, one keystroke per choice written to the asking agent's PTY and none for an ask that
 * already cleared or held, the cell's asks oldest first with "+N more", a card that clears
 * resolving in place with what its clearing says (the person's input to its CLI included), and a
 * failed write showing the card live again. With the tiles flag off nothing mounts.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";

const h = vi.hoisted(() => ({
  tiles: true,
  writes: [] as [string, string][],
  // When set, the next write waits on this and rejects with it.
  failWrite: null as Promise<never> | null,
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  getTilesEnabled: vi.fn(async () => h.tiles),
  writePty: vi.fn(async (sessionId: string, data: string) => {
    h.writes.push([sessionId, data]);
    if (h.failWrite) await h.failWrite;
  }),
}));

import asks from "@/features/inbox/lib/fixtures/permission-asks.json";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { AskHeld, ClaudeHookEvent } from "@/shared/lib/agent-state";
import type { PermissionAsk } from "@/shared/lib/permission-ask";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { resetAgentTileViewsForTests, storedAgentTileView } from "../stores/agent-tile-view";
import { ASK_ARM_MS, AskCard, usePermissionStackSlot } from "./permission-card";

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

/** Past the arming delay of every card on screen. */
const arm = () => act(() => vi.advanceTimersByTime(ASK_ARM_MS));

/** `event` on `sessionId`'s carried ask, then past the arming delay of the card it shows. */
function hook(sessionId: string, event: ClaudeHookEvent, ask?: PermissionAsk, cliSession?: string) {
  act(() =>
    useAgentStateStore.getState().recordAsk(sessionId, {
      kind: "hook",
      event,
      ...(ask ? { ask } : {}),
      ...(cliSession ? { cliSession } : {}),
    }),
  );
  arm();
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

/** A write that fails when `fail` is called. */
function failingWrite(): () => Promise<void> {
  let fail = () => {};
  h.failWrite = new Promise<never>((_, reject) => {
    fail = () => reject(new Error("the PTY is gone"));
  });
  h.failWrite.catch(() => {});
  return () => act(async () => fail());
}

function Slot({ tileKey }: { tileKey: string }) {
  return <>{usePermissionStackSlot(tileKey, TEAM)}</>;
}

const flagRead = () => act(async () => {});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  h.tiles = true;
  h.writes = [];
  h.failWrite = null;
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
  const armed = (ask: PermissionAsk | null) => {
    card(ask);
    arm();
  };

  it("mirrors the runtime's choices, after the peek region in reading and focus order", async () => {
    armed(editAt);
    const region = screen.getByRole("region", { name: "What design wants to change" });
    expect(region.textContent).toBe("-hello+goodbye");
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons).toEqual([
      "Allow once",
      "Allow edits for this session (accept edits)",
      "No, tell it what to do",
      "Open its CLI",
    ]);
    expect(screen.getByText("/tmp/claude-hook-capture/notes.txt").tagName).toBe("CODE");
    await user().tab();
    expect(document.activeElement).toBe(region);
    await user().tab();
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

  it("shows the first 6 diff lines and how many more, and offers only Open its CLI", () => {
    const text = Array.from({ length: 44 }, (_, i) => `+${i}`).join("\n");
    armed({ ...editAt, preview: { ...editAt.preview, text, lines: 44 } });
    expect(screen.getByRole("region").children).toHaveLength(8);
    expect(screen.getByText("+38 more lines")).toBeTruthy();
    expect(
      screen.getByText("Only part of the change shows here. Answer it in its CLI."),
    ).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open its CLI"]);
  });

  it("offers Allow on a diff shown whole, and only Open its CLI on one the hook cut", () => {
    const text = Array.from({ length: 6 }, (_, i) => `+${i}`).join("\n");
    armed({ ...editAt, preview: { ...editAt.preview, text, lines: 6 } });
    expect(screen.queryByText("+0 more lines")).toBeNull();
    expect(screen.queryByText(/Only part of the change/)).toBeNull();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    cleanup();
    armed({ ...editAt, preview: { ...editAt.preview, text, lines: 6, cut: true } });
    expect(screen.getByText(/Only part of the change shows here/)).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open its CLI"]);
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

  it.each([
    ["Cut at 400 characters", "x".repeat(401)],
    ["Cut at 4 lines", "a\nb\nc\nd\ne"],
  ])("says a command was cut and why: %s", (note, text) => {
    card({ ...bashAt, preview: { ...bashAt.preview, text } });
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open its CLI"]);
  });

  it("shows hidden characters escaped and offers only Open its CLI", () => {
    card({ ...bashAt, preview: { ...bashAt.preview, text: "rm -rf /tmp/x\u202e" } });
    expect(screen.getByRole("region").textContent).toContain("rm -rf /tmp/x[U+202E]");
    expect(screen.getByText(/Hidden characters are shown as/)).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open its CLI"]);
  });

  it.each<[string, Partial<PermissionAsk["preview"]>, string]>([
    ["a Write", { whole_file: true }, "Writes the whole file"],
    ["a replace-all edit", { replace_all: true, matches: 3 }, "Replaces all 3 matches"],
    ["a replace-all edit of one match", { replace_all: true, matches: 1 }, "Replaces 1 match"],
    ["a replace-all edit of an unread file", { replace_all: true }, "Replaces every match"],
  ])("says what %s does beyond its diff", (_name, extra, note) => {
    card({ ...editAt, preview: { ...editAt.preview, ...extra } });
    expect(screen.getByText(note)).toBeTruthy();
  });

  it.each<[NonNullable<AskHeld>, RegExp]>([
    ["replaced", /Another ask came before the last was answered/],
    ["other-session", /doesn't name the CLI session this tab is bound to/],
  ])("offers only Open its CLI for an ask held as %s, saying why", (held, note) => {
    render(
      <AskCard
        entry={{ name: "design", ask: editAt, held }}
        onAnswer={() => {}}
        onOpenCli={() => {}}
      />,
    );
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Open its CLI"]);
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
      await user().click(screen.getByRole("button", { name: choice.label }));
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
    // The CLI answered between the card's last render and the click: one act, so the click
    // reaches the live button before the card redraws as resolved.
    act(() => {
      useAgentStateStore.getState().recordAsk("sid-design", { kind: "hook", event: "PostToolUse" });
      expect(useAgentStateStore.getState().askBySession["sid-design"]?.ask).toBeUndefined();
      expect(allow.isConnected).toBe(true);
      allow.click();
    });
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
    await user().click(more);
    expect(screen.getAllByTestId("permission-card").map((c) => c.textContent?.slice(0, 2))).toEqual(
      ["de", "ux"],
    );
  });

  it("shows the next ask in place once one is answered", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-ux", "PermissionRequest", bashAt);
    await user().click(screen.getByRole("button", { name: "Allow once" }));
    expect(h.writes).toEqual([["sid-design", "1"]]);
    const [next] = screen.getAllByTestId("permission-card");
    expect(next.textContent).toMatch(/^ux asks to run/);
    expect(screen.queryByRole("button", { name: /more/ })).toBeNull();
  });

  it("takes no click or Enter on the next card until it arms, nor focuses its Allow", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-ux", "PermissionRequest", bashAt);
    await user().click(screen.getByRole("button", { name: "Allow once" }));
    expect(h.writes).toEqual([["sid-design", "1"]]);
    const next = screen.getByRole("button", { name: "Allow once" });
    expect(next.closest("[role=group]")?.textContent).toMatch(/^ux asks to run/);
    expect(document.activeElement).not.toBe(next);
    // A double click or a held Enter meant for the first card lands on the next at once.
    await user().keyboard("{Enter}");
    act(() => next.click());
    expect(h.writes).toEqual([["sid-design", "1"]]);
    arm();
    await user().click(next);
    expect(h.writes).toEqual([
      ["sid-design", "1"],
      ["sid-ux", "1"],
    ]);
  });

  it("takes no click on a card that shifts into an answered card's spot until it re-arms", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-ux", "PermissionRequest", bashAt);
    hook("sid-lead", "PermissionRequest", { ...BASH, at_ms: at(3) });
    await user().click(screen.getByRole("button", { name: /\+2 more/ }));
    arm();
    await user().click(screen.getAllByRole("button", { name: "Allow once" })[0]);
    expect(h.writes).toEqual([["sid-design", "1"]]);
    // The lead's card moved up into the spot the answered card's neighbour held.
    const moved = screen.getAllByTestId("permission-card").at(-1) as HTMLElement;
    expect(moved.textContent).toMatch(/^lead asks to run/);
    const allow = within(moved).getByRole("button", { name: "Allow once" });
    await user().keyboard("{Enter}");
    act(() => allow.click());
    expect(h.writes).toEqual([["sid-design", "1"]]);
    arm();
    await user().click(allow);
    expect(h.writes).toEqual([
      ["sid-design", "1"],
      ["sid-lead", "1"],
    ]);
  });

  it("writes nothing from a cleared card's click when the same agent has asked again", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    const stale = screen.getByRole("button", { name: "Allow once" });
    // One act: the click reaches the cleared card's live button, after its agent's newer ask
    // took the store and before the card redraws.
    act(() => {
      const { recordAsk } = useAgentStateStore.getState();
      recordAsk("sid-design", { kind: "hook", event: "PostToolUse" });
      recordAsk("sid-design", { kind: "hook", event: "PermissionRequest", ask: bashAt });
      expect(stale.isConnected).toBe(true);
      stale.click();
    });
    expect(h.writes).toEqual([]);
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

  it("names the agent that answered an ask, its choice and when", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    act(() =>
      useAgentStateStore.getState().recordAsk("sid-design", {
        kind: "hook",
        event: "PostToolUse",
        answeredBy: { by: "review", choiceLabel: "Allow once", atMs: at(7), askAtMs: editAt.at_ms },
      }),
    );
    expect(screen.getByTestId("permission-resolved").textContent).toMatch(
      /^design asked to edit notes\.txt\. Answered by review · Allow once · \d\d:\d\d$/,
    );
    expect(h.writes).toEqual([]);
  });

  it("holds a second ask that came with nothing clearing the first, writing nothing", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-design", "PermissionRequest", { ...bashAt, at_ms: at(3) });
    const [card] = screen.getAllByTestId("permission-card");
    expect(card.textContent).toMatch(/Another ask came before the last was answered/);
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
    expect(h.writes).toEqual([]);
  });

  it("holds an ask that names another CLI session than the tab's", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "UserPromptSubmit", undefined, "cli-a");
    hook("sid-design", "PermissionRequest", editAt, "cli-b");
    expect(screen.getByTestId("permission-card").textContent).toMatch(
      /doesn't name the CLI session this tab is bound to/,
    );
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("holds the real card when a forged clearing hook and a forged ask follow, typing nothing", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt, "cli-a");
    const allow = screen.getByRole("button", { name: "Allow once" });
    // The forgery lands between the card's last render and the click: one act, so the click
    // reaches the live button before the card redraws as held.
    act(() => {
      const { recordAsk } = useAgentStateStore.getState();
      recordAsk("sid-design", { kind: "hook", event: "PostToolUse" });
      const forged = { ...bashAt, at_ms: at(3) };
      recordAsk("sid-design", { kind: "hook", event: "PermissionRequest", ask: forged });
      expect(useAgentStateStore.getState().askBySession["sid-design"]?.held).toBe("replaced");
      expect(allow.isConnected).toBe(true);
      allow.click();
    });
    expect(h.writes).toEqual([]);
    const [card] = screen.getAllByTestId("permission-card");
    expect(card.textContent).toMatch(/^design asks to edit/);
    expect(card.textContent).toMatch(/Another ask came before the last was answered/);
    expect(screen.queryByTestId("permission-resolved")).toBeNull();
    expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
  });

  it("resolves an ask the person answers in its CLI, with no buttons", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    act(() => useAgentStateStore.getState().recordAsk("sid-design", { kind: "input" }));
    expect(screen.queryByTestId("permission-card")).toBeNull();
    expect(screen.getByTestId("permission-resolved").textContent).toMatch(
      /^design asked to edit notes\.txt\. Answered in its CLI · \d\d:\d\d$/,
    );
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("shows the card live again when its answer fails to write", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    const fail = failingWrite();
    await user().click(screen.getByRole("button", { name: "Allow once" }));
    expect(screen.getByTestId("permission-resolved").textContent).toMatch(/Answered here/);
    await fail();
    expect(screen.queryByTestId("permission-resolved")).toBeNull();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  });

  it("says it couldn't answer when the failed ask can't show live again", async () => {
    render(<Slot tileKey={LEAD} />);
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    const fail = failingWrite();
    await user().click(screen.getByRole("button", { name: "Allow once" }));
    hook("sid-design", "PermissionRequest", { ...bashAt, at_ms: at(3) });
    await fail();
    expect(screen.getByTestId("permission-resolved").textContent).toMatch(
      /^design asked to edit notes\.txt\. Couldn't answer — open its CLI · \d\d:\d\d Open its CLI$/,
    );
    h.failWrite = null;
    await user().click(
      screen
        .getAllByRole("button", { name: "Open its CLI" })
        .find((b) => !b.closest("[role=group]"))!,
    );
    expect(storedAgentTileView(DESIGN)).toBe("cli");
  });

  it("re-renders no other cell's stack slot for an ask in this one", async () => {
    useTileCellTabs.setState({
      byTeam: {
        [TEAM]: new Map([
          ["cell-1", { keys: [LEAD, DESIGN], active: LEAD }],
          ["cell-2", { keys: [UX], active: UX }],
        ]),
      },
    });
    const renders = { here: 0, there: 0 };
    render(
      <>
        <Profiler id="here" onRender={() => renders.here++}>
          <Slot tileKey={LEAD} />
        </Profiler>
        <Profiler id="there" onRender={() => renders.there++}>
          <Slot tileKey={UX} />
        </Profiler>
      </>,
    );
    await flagRead();
    const before = { ...renders };
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-design", "PostToolUse");
    expect(renders.here).toBeGreaterThan(before.here);
    expect(renders.there).toBe(before.there);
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
    await user().click(screen.getByRole("button", { name: "Open its CLI" }));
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
