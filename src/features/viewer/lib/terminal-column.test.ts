// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import {
  isBottomSlot,
  isConsoleLayout,
  isMainSlot,
  isTerminalColumnShown,
  isTerminalSplitShown,
  isTerminalVisible,
  openWorkspaceLabel,
} from "./terminal-column";

describe("isTerminalColumnShown", () => {
  it("full-screen CLI is always shown", () => {
    expect(isTerminalColumnShown({ layoutMode: "console", terminalVisible: true })).toBe(true);
    expect(isTerminalColumnShown({ layoutMode: "console", terminalVisible: false })).toBe(true);
  });

  it("the collapsed (viewer) layout is closed, whatever the visibility flag says", () => {
    expect(isTerminalColumnShown({ layoutMode: "viewer", terminalVisible: true })).toBe(false);
  });

  it("otherwise follows terminalVisible, closed when never settled", () => {
    expect(isTerminalColumnShown({ layoutMode: "shared", terminalVisible: true })).toBe(true);
    expect(isTerminalColumnShown({ layoutMode: "shared", terminalVisible: false })).toBe(false);
    expect(isTerminalColumnShown({ layoutMode: null, terminalVisible: false })).toBe(false);
  });
});

describe("isTerminalSplitShown", () => {
  it("shows the split only when the column is shown outside full-screen CLI", () => {
    expect(isTerminalSplitShown({ layoutMode: null, terminalVisible: true })).toBe(true);
    expect(isTerminalSplitShown({ layoutMode: "shared", terminalVisible: true })).toBe(true);
    expect(isTerminalSplitShown({ layoutMode: "viewer", terminalVisible: true })).toBe(false);
    expect(isTerminalSplitShown({ layoutMode: "shared", terminalVisible: false })).toBe(false);
    expect(isTerminalSplitShown({ layoutMode: null, terminalVisible: false })).toBe(false);
  });

  it("is never on in full-screen CLI, which has no split", () => {
    expect(isTerminalSplitShown({ layoutMode: "console", terminalVisible: true })).toBe(false);
  });
});

it("without a shown team saved console or shared chrome shows no column or split", () => {
  for (const layoutMode of ["console", "shared"]) {
    expect(isTerminalColumnShown({ layoutMode, terminalVisible: true }, false)).toBe(false);
    expect(isTerminalSplitShown({ layoutMode, terminalVisible: true }, false)).toBe(false);
  }
});

describe("the bottom slot", () => {
  const slot = { terminalLayout: { bottomSlot: true } };
  const SAVED = [
    { layoutMode: "viewer", terminalVisible: false },
    { layoutMode: "console", terminalVisible: true },
    { layoutMode: "shared", terminalVisible: false },
    { layoutMode: null, terminalVisible: false },
  ];

  it("shows as a split unless hidden or full screen, which hides main and the divider", () => {
    for (const saved of SAVED) {
      const s = { ...saved, ...slot };
      // ⌘\ hides it as it hid the pane: the collapsed (viewer) layout.
      const shown = saved.layoutMode !== "viewer";
      expect(isBottomSlot(s), JSON.stringify(saved)).toBe(true);
      expect(isTerminalColumnShown(s), JSON.stringify(saved)).toBe(shown);
      // Full screen is the `console` layout, as in the classic pane: no split, and main hidden.
      const full = saved.layoutMode === "console";
      expect(isTerminalSplitShown(s), JSON.stringify(saved)).toBe(shown && !full);
      expect(isConsoleLayout(s), JSON.stringify(saved)).toBe(full);
      expect(isTerminalVisible(s), JSON.stringify(saved)).toBe(shown);
    }
  });

  it("still shows nothing with no team", () => {
    expect(isTerminalColumnShown({ ...SAVED[2], ...slot }, false)).toBe(false);
    expect(isTerminalSplitShown({ ...SAVED[2], ...slot }, false)).toBe(false);
  });

  it("off (or never read) leaves every predicate on the saved fields, as today", () => {
    for (const terminalLayout of [undefined, {}, { bottomSlot: false }]) {
      const s = { layoutMode: "console", terminalVisible: false, terminalLayout };
      expect(isBottomSlot(s)).toBe(false);
      expect(isConsoleLayout(s)).toBe(true);
      expect(isTerminalVisible(s)).toBe(false);
      expect(isTerminalColumnShown({ ...s, layoutMode: "viewer" })).toBe(false);
    }
  });
});

describe("a closed workspace's Open", () => {
  it.each([
    ["main's slot on", { bottomSlot: true, mainSlot: true }, "Open"],
    ["the bottom slot alone", { bottomSlot: true }, "Open below"],
    ["the classic layout", {}, "Open below"],
  ])("reads its place with %s", (_, terminalLayout, label) => {
    expect(openWorkspaceLabel(isMainSlot({ terminalLayout }))).toBe(label);
  });
});

describe("main's slot", () => {
  it("is on only with the bottom slot on too", () => {
    const cells: [{ bottomSlot?: boolean; mainSlot?: boolean } | undefined, boolean][] = [
      [{ bottomSlot: true, mainSlot: true }, true],
      [{ bottomSlot: false, mainSlot: true }, false],
      [{ mainSlot: true }, false],
      [{ bottomSlot: true, mainSlot: false }, false],
      [{ bottomSlot: true }, false],
      [{}, false],
      [undefined, false],
    ];
    for (const [terminalLayout, on] of cells) {
      expect(isMainSlot({ terminalLayout }), JSON.stringify(terminalLayout)).toBe(on);
    }
  });

  it("with the bottom slot off, leaves the saved console layout as today", () => {
    const s = { layoutMode: "console", terminalVisible: false, terminalLayout: { mainSlot: true } };
    expect(isConsoleLayout(s)).toBe(true);
    expect(isTerminalVisible(s)).toBe(false);
  });
});
