// SPDX-License-Identifier: MIT
/**
 * A permission ask in a small agent tile (under 320 px wide or 360 px tall): one line per
 * `permissionPeek` kind, the oldest ask with "+N" when more wait, and Review opening the full
 * stack in place with focus on the peek. Esc from inside the card closes it back to the line,
 * Esc in the composer does not, an ask that clears takes its line, and a card Review opened stays
 * open across the size boundary. With the tiles flag off nothing mounts.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, type ReactNode } from "react";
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
import { tileSizeClass, type TileSizeClass } from "@/shared/tiling/size-class";
import { TileSizeClassContext } from "@/shared/tiling/use-tile-size-class";

import { useAgentListProjectionStore } from "../lib/agent-list-projection";
import { ASK_ARM_MS, lineFit, usePermissionStackSlot } from "./permission-card";

const TEAM = "acme:default";
const LEAD = "agent:acme:default/lead";
const DESIGN = "agent:acme:default/design";
const UX = "agent:acme:default/ux";
const at = (minute: number) => new Date(2026, 10, 30, 14, minute).getTime();

const BASH = { ...(asks.bash as PermissionAsk), at_ms: at(2) };
const EDIT = asks.edit as PermissionAsk;
const MOCKUPS = "/repo/design/SPRINT-5/mockups.html";
const editAt = {
  ...EDIT,
  preview: { ...EDIT.preview, path: MOCKUPS },
  at_ms: at(1),
} as PermissionAsk;
const noneAt = {
  ...BASH,
  tool: "WebFetch",
  preview: { kind: "none", cut: false, lines: 0 },
  at_ms: at(3),
} as unknown as PermissionAsk;

const XS = tileSizeClass({ width: 250, height: 600 });
const XS_EDGE = tileSizeClass({ width: 319, height: 600 });
const SHORT = tileSizeClass({ width: 600, height: 359 });
const FULL_W = tileSizeClass({ width: 320, height: 600 });
const FULL_H = tileSizeClass({ width: 600, height: 360 });

const row = (name: string, sessionId: string | null): SessionListRow =>
  ({
    handle: `_worker/acme/default/${name}`,
    sessionId,
    state: sessionId ? "running" : "exited",
  }) as SessionListRow;

function hook(sessionId: string, event: ClaudeHookEvent, ask?: PermissionAsk) {
  act(() =>
    useAgentStateStore
      .getState()
      .recordAsk(sessionId, { kind: "hook", event, ...(ask ? { ask } : {}) }),
  );
  act(() => vi.advanceTimersByTime(ASK_ARM_MS));
}

const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
const flagRead = () => act(async () => {});

function Slot({ tileKey = LEAD }: { tileKey?: string }) {
  return <>{usePermissionStackSlot(tileKey, TEAM)}</>;
}

/** The slot in a tile of `size`, with a composer below it, as the chat draws them. */
function Tile({ size, children }: { size: TileSizeClass; children?: ReactNode }) {
  return (
    <TileSizeClassContext.Provider value={size}>
      <Slot />
      {children}
      <textarea aria-label="Message" />
    </TileSizeClassContext.Provider>
  );
}

async function mount(size: TileSizeClass) {
  const view = render(<Tile size={size} />);
  await flagRead();
  return { ...view, resize: (next: TileSizeClass) => view.rerender(<Tile size={next} />) };
}

const line = () => screen.queryByTestId("permission-line");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  h.tiles = true;
  h.writes = [];
  resetTilesEnabledForTests();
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
  useTileCellTabs.setState({
    byTeam: { [TEAM]: new Map([["cell-1", { keys: [LEAD, DESIGN, UX], active: LEAD }]]) },
  });
});

describe("the one-line permission card", () => {
  it.each<[string, PermissionAsk, string, string]>([
    ["an edit", editAt, "design: edit mockups.html", `design asks to edit ${MOCKUPS}`],
    ["a Bash ask", BASH, "design: run touch created.txt", "design asks to run touch created.txt"],
    ["neither", noneAt, "design: needs permission", "design needs permission"],
  ])("reads %s on one line, named in full", async (_, ask, text, name) => {
    await mount(XS);
    hook("sid-design", "PermissionRequest", ask);
    expect(screen.queryByTestId("permission-card")).toBeNull();
    expect(line()?.textContent).toBe(`${text}Review`);
    expect(screen.getByRole("group", { name })).toBe(line());
    expect(screen.getByRole("button", { name: "Review" })).toBeTruthy();
  });

  it("names the file by its base name, its full path in the tooltip", async () => {
    await mount(SHORT);
    hook("sid-design", "PermissionRequest", editAt);
    const file = screen.getByText("mockups.html");
    expect(file.getAttribute("title")).toBe(MOCKUPS);
    expect(line()?.textContent).not.toContain("/repo/");
  });

  it.each<[string, TileSizeClass, boolean]>([
    ["250 px wide", XS, true],
    ["319 px wide", XS_EDGE, true],
    ["359 px tall", SHORT, true],
    ["320 px wide", FULL_W, false],
    ["360 px tall", FULL_H, false],
  ])("at %s shows the line: %s", async (_, size, oneLine) => {
    await mount(size);
    hook("sid-design", "PermissionRequest", editAt);
    expect(!!line()).toBe(oneLine);
    expect(screen.queryAllByTestId("permission-card")).toHaveLength(oneLine ? 0 : 1);
  });

  it("shows the oldest of two asks with +1, and the next once it is answered", async () => {
    await mount(XS);
    hook("sid-ux", "PermissionRequest", BASH);
    hook("sid-design", "PermissionRequest", editAt);
    expect(line()?.textContent).toBe("design: edit mockups.html+1Review");
    await user().click(screen.getByRole("button", { name: "Review" }));
    act(() => vi.advanceTimersByTime(ASK_ARM_MS));
    expect(screen.getByRole("button", { name: /\+1 more/ })).toBeTruthy();
    await user().click(screen.getByRole("button", { name: "Allow once" }));
    expect(h.writes).toEqual([["sid-design", "1"]]);
    // The stack Review opened stays open on the next ask.
    const [next] = screen.getAllByTestId("permission-card");
    expect(next.textContent).toMatch(/^ux asks to run/);
  });

  it("opens the full card above the composer with focus on the peek, before Allow", async () => {
    await mount(XS);
    hook("sid-design", "PermissionRequest", editAt);
    screen.getByRole("button", { name: "Review" }).focus();
    await user().keyboard("{Enter}");
    expect(line()).toBeNull();
    const peek = screen.getByRole("region", { name: "What design wants to change" });
    expect(document.activeElement).toBe(peek);
    const allow = screen.getByRole("button", { name: "Allow once" });
    expect(peek.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const composer = screen.getByRole("textbox", { name: "Message" });
    const stack = screen.getByTestId("permission-stack");
    expect(stack.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("closes back to the line on Esc from inside the card, not from the composer", async () => {
    const escapes: boolean[] = [];
    render(
      <div onKeyDown={(e) => e.key === "Escape" && escapes.push(e.defaultPrevented)}>
        <Tile size={XS} />
      </div>,
    );
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    await user().click(screen.getByRole("button", { name: "Review" }));

    // In the composer, Esc stays the chat's own (Interrupt): the card stays open.
    screen.getByRole("textbox", { name: "Message" }).focus();
    await user().keyboard("{Escape}");
    expect(screen.getByTestId("permission-card")).toBeTruthy();
    expect(escapes).toEqual([false]);

    screen.getByRole("region", { name: "What design wants to change" }).focus();
    await user().keyboard("{Escape}");
    expect(screen.queryByTestId("permission-card")).toBeNull();
    // Taken by the card, so the chat does not also flip to its CLI.
    expect(escapes).toEqual([false, true]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Review" }));
  });

  it.each<[string, ClaudeHookEvent]>([
    ["answered in its CLI", "PostToolUse"],
    ["cleared by the person's input", "UserPromptSubmit"],
  ])("goes when its ask is %s, with no resolved line", async (_, event) => {
    await mount(XS);
    hook("sid-design", "PermissionRequest", editAt);
    hook("sid-design", event);
    expect(screen.queryByTestId("permission-stack")).toBeNull();
  });

  it("closes the card Review opened when its ask clears", async () => {
    const tile = await mount(SHORT);
    hook("sid-design", "PermissionRequest", editAt);
    await user().click(screen.getByRole("button", { name: "Review" }));
    hook("sid-design", "PostToolUse");
    expect(screen.queryByTestId("permission-card")).toBeNull();
    // A later ask shows as its line again.
    hook("sid-design", "PermissionRequest", { ...editAt, at_ms: at(5) });
    expect(line()).toBeTruthy();
    tile.unmount();
  });

  it("keeps the card Review opened across the size boundary until it is dismissed", async () => {
    const tile = await mount(SHORT);
    hook("sid-design", "PermissionRequest", editAt);
    await user().click(screen.getByRole("button", { name: "Review" }));
    tile.resize(FULL_H);
    expect(screen.getByTestId("permission-card")).toBeTruthy();
    tile.resize(SHORT);
    expect(screen.getByTestId("permission-card")).toBeTruthy();
    expect(line()).toBeNull();
    screen.getByRole("region", { name: "What design wants to change" }).focus();
    await user().keyboard("{Escape}");
    expect(line()).toBeTruthy();
  });

  it("follows the size class live without Review", async () => {
    const tile = await mount(FULL_W);
    hook("sid-design", "PermissionRequest", editAt);
    expect(screen.getByTestId("permission-card")).toBeTruthy();
    tile.resize(XS);
    expect(line()).toBeTruthy();
    tile.resize(FULL_W);
    expect(line()).toBeNull();
  });

  it("re-renders nothing for a resize within the class", async () => {
    let renders = 0;
    const view = render(
      <Profiler id="slot" onRender={() => renders++}>
        <Tile size={XS} />
      </Profiler>,
    );
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    const before = renders;
    view.rerender(
      <Profiler id="slot" onRender={() => renders++}>
        <Tile size={tileSizeClass({ width: 300, height: 800 })} />
      </Profiler>,
    );
    // The outer rerender itself is one commit; the class object is the same, so no more.
    expect(renders).toBe(before + 1);
    expect(line()).toBeTruthy();
  });

  it("mounts nothing with the tiles flag off", async () => {
    h.tiles = false;
    const view = render(
      <TileSizeClassContext.Provider value={XS}>
        <Slot />
      </TileSizeClassContext.Provider>,
    );
    await flagRead();
    hook("sid-design", "PermissionRequest", editAt);
    expect(view.container.innerHTML).toBe("");
  });
});

describe("the line's fit", () => {
  const parts = { what: 120, more: 0, label: 60, icon: 24, gaps: 12 };
  it("names Review while it fits, then shows its icon, then wraps", () => {
    // The name keeps 28 px: 28 + 120 + 12 = 160 before Review.
    expect(lineFit(220, parts)).toBe("label");
    expect(lineFit(219, parts)).toBe("icon");
    expect(lineFit(184, parts)).toBe("icon");
    expect(lineFit(183, parts)).toBe("wrap");
  });
});
