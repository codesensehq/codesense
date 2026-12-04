// SPDX-License-Identifier: MIT
/**
 * The panel behaviour module, keyed by panel: each panel's defaults, a saved choice over them, a
 * corrupted save read as the defaults, and the one over/push layout for any panel.
 */
import { describe, expect, it } from "vitest";

import {
  PANELS,
  PANEL_DEFAULTS,
  panelBehaviour,
  panelLayout,
  panelMode,
  panelModeLabel,
  resolvePanelSettings,
  withPanelMode,
} from "./panel-behaviour";

describe("panel behaviour, keyed by panel", () => {
  it("has mode, visibility, size and full screen for every panel; the nav and the right push, the bottom opens over", () => {
    expect(PANELS).toEqual(["nav", "right", "bottom"]);
    for (const panel of PANELS) {
      expect(Object.keys(PANEL_DEFAULTS[panel]).sort(), panel).toEqual([
        "fullscreen",
        "mode",
        "size",
        "visible",
      ]);
    }
    expect(panelMode(undefined, "nav")).toBe("push");
    expect(panelMode(undefined, "right")).toBe("push");
    expect(panelMode(undefined, "bottom")).toBe("over");
  });

  it("reads a saved choice over the panel's defaults, and sets one panel's without touching another's", () => {
    const saved = withPanelMode(undefined, "bottom", "push");
    expect(saved).toEqual({ bottom: { mode: "push" } });
    expect(panelMode(saved, "bottom")).toBe("push");
    expect(panelMode(saved, "nav")).toBe("push");
    const both = withPanelMode(saved, "nav", "over");
    expect(panelMode(both, "nav")).toBe("over");
    expect(panelMode(both, "bottom")).toBe("push");
    expect(panelBehaviour(both, "bottom")).toEqual({ ...PANEL_DEFAULTS.bottom, mode: "push" });
  });

  it("reads a corrupted save as the defaults, keeping only valid parts of known panels", () => {
    expect(resolvePanelSettings(null)).toEqual({});
    expect(resolvePanelSettings("over")).toEqual({});
    expect(
      resolvePanelSettings({
        bottom: { mode: "sideways", visible: "yes", size: 0.4, fullscreen: true },
        right: { mode: "over" },
        dock: { mode: "push" },
        nav: 3,
      }),
    ).toEqual({ bottom: { size: 0.4, fullscreen: true }, right: { mode: "over" } });
    expect(panelMode({ bottom: { mode: "sideways" as never } }, "bottom")).toBe("over");
  });

  it("names the modes for the panel's side", () => {
    expect(panelModeLabel("bottom", "push")).toBe("Pushes main up");
    expect(panelModeLabel("nav", "push")).toBe("Pushes main aside");
    expect(panelModeLabel("right", "push")).toBe("Pushes main aside");
    for (const panel of PANELS) expect(panelModeLabel(panel, "over")).toBe("Opens over main");
  });
});

describe("panelLayout: one over/push layout for any panel", () => {
  const share = "var(--split, 0.6)";
  const size = "240px";

  it("push: main and the panel split the length by main's share, the edge where it is", () => {
    for (const panel of PANELS) {
      expect(panelLayout(panel, "push", { share, size }), panel).toEqual({
        main: { flex: share },
        panel: { flex: `calc(1 - ${share})` },
        covers: {},
        edgeOffset: null,
      });
    }
  });

  it("over: main keeps the whole length, isolated, telling its scrollers (and any layer of its content) how much its side has covered; the panel keeps its size on a layer above, its edge out by it", () => {
    const sides = { nav: "left", right: "right", bottom: "bottom" } as const;
    for (const panel of PANELS) {
      const layout = panelLayout(panel, "over", { share, size });
      expect(layout.main, panel).toEqual({
        flex: "1 1 0",
        isolation: "isolate",
        [`--cs-under-${sides[panel]}`]: size,
      });
      expect(layout.panel, panel).toEqual({ flex: `0 0 ${size}`, position: "relative", zIndex: 1 });
      // The same cover, without the isolation, for a layer drawing main's content outside main.
      expect(layout.covers, panel).toEqual({ [`--cs-under-${sides[panel]}`]: size });
      expect(layout.edgeOffset, panel).toBe(size);
    }
  });
});
