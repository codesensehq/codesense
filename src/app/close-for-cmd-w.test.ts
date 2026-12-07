// SPDX-License-Identifier: MIT
/** ⌘W's one decision: `main` keeps its cases and their order; a satellite closes its item or,
 *  empty, itself; nothing forwards. */
import { describe, expect, it, vi } from "vitest";

const { emitTo } = vi.hoisted(() => ({ emitTo: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/event", async (importActual) => ({
  ...(await importActual<typeof import("@tauri-apps/api/event")>()),
  emitTo,
}));

const area = vi.hoisted(() => ({ close: vi.fn(() => false), tile: vi.fn(() => false) }));
vi.mock("@/features/shell/file-area/file-area", () => ({ closeFocusedFileAreaTab: area.close }));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({ closeFocusedTab: area.tile }));

import { closeForCmdW, mainCmdWCases, type MainCmdWCases } from "./close-for-cmd-w";

/** `main`'s cases with none applying; `calls` records each effect. */
function cases(over: Partial<MainCmdWCases> = {}): MainCmdWCases & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    rowPopupFocused: () => false,
    inWorktreeEditor: () => false,
    exitOverlay: () => false,
    noTeamTab: () => null,
    closeNoTeamTab: (t) => calls.push(`closeNoTeamTab ${t}`),
    runOutputFocused: () => false,
    closeRunOutput: () => calls.push("closeRunOutput"),
    closeFocusedTile: () => false,
    terminalFocused: () => false,
    closeTerminalTab: () => calls.push("closeTerminalTab"),
    activeFileTab: () => null,
    closeFileTab: (t) => calls.push(`closeFileTab ${t}`),
    rootToFocus: () => null,
    focusRoot: (id) => calls.push(`focusRoot ${id}`),
    ...over,
  };
}

function satellite(kind: string) {
  const ctx = { window: "satellite" as const, kind, closeItem: vi.fn(), closeWindow: vi.fn() };
  return { ctx, outcome: closeForCmdW(ctx) };
}

describe("⌘W in main", () => {
  it("passes to the row popup and the worktree editor, which close themselves", () => {
    for (const over of [{ rowPopupFocused: () => true }, { inWorktreeEditor: () => true }]) {
      const c = cases({ ...over, activeFileTab: () => "/a.md" });
      expect(closeForCmdW({ window: "main", cases: c })).toBe("pass");
      expect(c.calls).toEqual([]);
    }
  });

  it("closes the first case that applies, in order", () => {
    const all: Partial<MainCmdWCases> = {
      exitOverlay: () => true,
      noTeamTab: () => "settings",
      runOutputFocused: () => true,
      closeFocusedTile: () => true,
      terminalFocused: () => true,
      activeFileTab: () => "/a.md",
      rootToFocus: () => "root-1",
    };
    const order: [keyof MainCmdWCases, string[]][] = [
      ["exitOverlay", []],
      ["noTeamTab", ["closeNoTeamTab settings"]],
      ["runOutputFocused", ["closeRunOutput"]],
      ["closeFocusedTile", []],
      ["terminalFocused", ["closeTerminalTab"]],
      ["activeFileTab", ["closeFileTab /a.md"]],
      ["rootToFocus", ["focusRoot root-1"]],
    ];
    // Each row turns off every case before it, so it is the first that applies.
    order.forEach(([key, calls], i) => {
      const off: Partial<MainCmdWCases> = {};
      for (const [k] of order.slice(0, i)) Object.assign(off, { [k]: cases()[k] });
      const c = cases({ ...all, ...off });
      expect(closeForCmdW({ window: "main", cases: c }), key).toBe("handled");
      expect(c.calls, key).toEqual(calls);
    });
  });

  it("passes with nothing to close, so the window closes", () => {
    expect(closeForCmdW({ window: "main", cases: cases() })).toBe("pass");
  });
});

describe("⌘W with focus in the file area", () => {
  it("closes the area's shown tab before any tile's, and a tile's when focus is not in the area", () => {
    area.close.mockReturnValueOnce(true);
    expect(mainCmdWCases().closeFocusedTile()).toBe(true);
    expect(area.tile).not.toHaveBeenCalled();
    area.tile.mockReturnValueOnce(true);
    expect(mainCmdWCases().closeFocusedTile()).toBe(true);
    expect(area.tile).toHaveBeenCalledOnce();
  });

  it("ends ⌘W there: no terminal, file tab or workspace hop runs after it", () => {
    const c = cases({
      closeFocusedTile: () => true,
      terminalFocused: () => true,
      activeFileTab: () => "/a.md",
      rootToFocus: () => "root-1",
    });
    expect(closeForCmdW({ window: "main", cases: c })).toBe("handled");
    expect(c.calls).toEqual([]);
  });
});

describe("⌘W in a satellite", () => {
  it("closes a tab satellite's item", () => {
    const { ctx, outcome } = satellite("tab");
    expect(outcome).toBe("handled");
    expect(ctx.closeItem).toHaveBeenCalledOnce();
    expect(ctx.closeWindow).not.toHaveBeenCalled();
  });

  it("closes an empty satellite's window", () => {
    const { ctx } = satellite("empty");
    expect(ctx.closeWindow).toHaveBeenCalledOnce();
    expect(ctx.closeItem).not.toHaveBeenCalled();
  });

  it("closes nothing for a kind it does not name", () => {
    const { ctx, outcome } = satellite("seeded-kind");
    expect(outcome).toBe("handled");
    expect(ctx.closeItem).not.toHaveBeenCalled();
    expect(ctx.closeWindow).not.toHaveBeenCalled();
  });

  it("never forwards to main", () => {
    for (const kind of ["tab", "empty", "seeded-kind"]) satellite(kind);
    expect(emitTo).not.toHaveBeenCalled();
  });
});

describe("⌘W in a workspace or group window", () => {
  function shell(over: { overlay?: boolean; tile?: boolean }) {
    const ctx = {
      window: "satellite" as const,
      kind: "shell",
      closeItem: vi.fn(),
      closeWindow: vi.fn(),
      exitOverlay: vi.fn(() => over.overlay ?? false),
      closeFocusedTile: vi.fn(() => over.tile ?? false),
    };
    return { ctx, outcome: closeForCmdW(ctx) };
  }

  it("closes an overlay first, then the tile's tab, then the window", () => {
    const a = shell({ overlay: true, tile: true });
    expect(a.ctx.closeFocusedTile).not.toHaveBeenCalled();
    expect(a.ctx.closeWindow).not.toHaveBeenCalled();
    const b = shell({ tile: true });
    expect(b.ctx.closeFocusedTile).toHaveBeenCalled();
    expect(b.ctx.closeWindow).not.toHaveBeenCalled();
    const c = shell({});
    expect(c.ctx.closeWindow).toHaveBeenCalledOnce();
    expect([a, b, c].map((x) => x.outcome)).toEqual(["handled", "handled", "handled"]);
    expect(c.ctx.closeItem).not.toHaveBeenCalled();
    expect(emitTo).not.toHaveBeenCalled();
  });
});
