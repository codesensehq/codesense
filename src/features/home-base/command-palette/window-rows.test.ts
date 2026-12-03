// SPDX-License-Identifier: MIT
/** The palette's window rows: Go to Window ▸ ‹title› for each window other than `main`, and
 *  Next Window, both only while a satellite is open. Picking a window row calls the focus
 *  handler and nothing else. */
import { describe, expect, it } from "vitest";

import { NEXT_WINDOW_ACTION } from "@/shared/windows/next-window-action";
import type { WindowRow } from "@/tauri/commands";

import {
  buildStaticItems,
  CP_TIER,
  decodeSelection,
  dispatchSelection,
  encodeSelection,
  type CommandPaletteHandlers,
} from "./command-palette-items";

const inputs = {
  teams: [],
  accounts: [],
  recentEpics: [],
  canAttach: false,
  canAddMachine: false,
  routineRunsWaiting: 0,
};

const row = (label: string, number: number, title = "Window"): WindowRow => ({
  label,
  kind: label === "main" ? "main" : "satellite",
  title,
  number,
});

const MAIN = row("main", 1, "CodeSense");

function windowRows(windows: WindowRow[], nextWindowChord?: string) {
  return buildStaticItems({ ...inputs, windows, nextWindowChord }).filter((i) => {
    const sel = decodeSelection(i.id);
    return (
      sel?.kind === "window" || (sel?.kind === "command" && sel.actionId === NEXT_WINDOW_ACTION.id)
    );
  });
}

describe("window rows", () => {
  it("lists nothing with only main open", () => {
    expect(windowRows([MAIN])).toEqual([]);
    expect(windowRows([])).toEqual([]);
  });

  it("lists Go to Window per window other than main, in list order, then Next Window", () => {
    const rows = windowRows([MAIN, row("pane-z", 2, "Release prep"), row("pane-a", 3, "Notes")]);
    expect(rows.map((r) => [r.id, r.label])).toEqual([
      ["window:pane-z", "Go to Window ▸ Release prep"],
      ["window:pane-a", "Go to Window ▸ Notes"],
      [encodeSelection({ kind: "command", actionId: NEXT_WINDOW_ACTION.id }), "Next Window"],
    ]);
    for (const r of rows) expect(r.tier).toBe(CP_TIER.action);
  });

  it("tells windows with one title apart by their window numbers, as the chip shows them", () => {
    const rows = windowRows([
      MAIN,
      row("pane-b", 2, "Release prep"),
      row("pane-c", 3, "Notes"),
      row("pane-d", 5, "Release prep"),
    ]);
    expect(rows.slice(0, 3).map((r) => r.label)).toEqual([
      "Go to Window ▸ Release prep · 2",
      "Go to Window ▸ Notes",
      "Go to Window ▸ Release prep · 5",
    ]);
  });

  it("lists the title as the snapshot gives it", () => {
    expect(windowRows([MAIN, row("pane-1", 2, "Window")])[0]?.label).toBe("Go to Window ▸ Window");
  });

  it("hints Set in Shortcuts on Next Window until it's bound, then shows the chord", () => {
    const unbound = windowRows([MAIN, row("pane-1", 2)]).at(-1)!;
    expect(unbound.sublabel).toMatch(/Set in Shortcuts/);
    expect(unbound.chord).toBeUndefined();
    const bound = windowRows([MAIN, row("pane-1", 2)], "⌥⌘N").at(-1)!;
    expect(bound.chord).toBe("⌥⌘N");
    expect(bound.sublabel).not.toMatch(/Set in Shortcuts/);
  });

  it("round-trips a window selection through its row id", () => {
    expect(encodeSelection({ kind: "window", label: "pane-1" })).toBe("window:pane-1");
    expect(decodeSelection("window:pane-1")).toEqual({ kind: "window", label: "pane-1" });
    expect(decodeSelection("window:")).toBeNull();
  });

  it("picking a window row calls the focus handler and nothing else", () => {
    const calls: string[] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) =>
        calls.push([name, ...args].join(":"));
    const handlers = {
      openTeam: record("openTeam"),
      attachRepo: record("attachRepo"),
      openEpicFile: record("openEpicFile"),
      switchAccount: record("switchAccount"),
      createTeam: record("createTeam"),
      openPane: record("openPane"),
      runCommand: record("runCommand"),
      openShortcuts: record("openShortcuts"),
      openRoutines: record("openRoutines"),
      openAgents: record("openAgents"),
      openSetup: record("openSetup"),
      openScratchSpace: record("openScratchSpace"),
      newNamedWorkspace: record("newNamedWorkspace"),
      openForeman: record("openForeman"),
      addMachine: record("addMachine"),
      focusWindow: record("focusWindow"),
      openInNewWindow: record("openInNewWindow"),
    } satisfies CommandPaletteHandlers;
    expect(dispatchSelection("window:pane-1", handlers, null)).toBe(true);
    expect(calls).toEqual(["focusWindow:pane-1"]);
  });
});
