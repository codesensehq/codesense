// SPDX-License-Identifier: MIT
/**
 * How the window's panels behave, one module for all of them: the nav, the right panel and the
 * bottom. Every panel has the same four parts: its mode (it opens over main, or pushes main
 * aside), whether it shows, its size and whether it fills the window. A behaviour a panel gains
 * goes here, so every panel has it.
 *
 * The person's choices are saved in the settings as `panels`, keyed by panel; a panel's unsaved
 * parts are its defaults (`PANEL_DEFAULTS`). The bottom and the right panel read their mode; the
 * right panel fills the window through `fullscreen`. A part saved before this module stays where
 * it was saved, read and written through the module's store (`@/shared/stores/panel-behaviour`):
 * the right panel's visibility is `rightPaneOpen` and its size `rightPaneRatio`, its share of the
 * main row, whichever surface draws there (the right pane, the right bar or the right area; each
 * keeps its own floor). The bottom's visibility and size still live in the CLI's chrome
 * (`layoutMode`, `terminalSplitRatio`).
 */
import type { CSSProperties } from "react";

/** The window's panels. */
export const PANELS = ["nav", "right", "bottom"] as const;
export type PanelId = (typeof PANELS)[number];

/** Over: the panel draws over main, which keeps its size. Push: main gives the panel its room. */
export type PanelMode = "over" | "push";
export const PANEL_MODES: readonly PanelMode[] = ["push", "over"];

export interface PanelBehaviour {
  mode: PanelMode;
  visible: boolean;
  /** Its share of the row or column it shares with main, or null for the panel's own default. */
  size: number | null;
  fullscreen: boolean;
}

/** What the settings save: any part of any panel's behaviour. */
export type PanelSettings = Partial<Record<PanelId, Partial<PanelBehaviour>>>;

export const PANEL_DEFAULTS: Readonly<Record<PanelId, Readonly<PanelBehaviour>>> = {
  nav: { mode: "push", visible: true, size: null, fullscreen: false },
  right: { mode: "push", visible: true, size: null, fullscreen: false },
  bottom: { mode: "push", visible: true, size: null, fullscreen: false },
};

/** The side of main each panel sits on. */
const PANEL_SIDES: Readonly<Record<PanelId, "left" | "right" | "bottom">> = {
  nav: "left",
  right: "right",
  bottom: "bottom",
};

/** How much of main a panel opening over it covers, on its side: a CSS length on main's style.
 *  Main's scrollers read it through {@link UNDER_PANEL_PAD} to scroll their last row clear. */
const underPanelVar = (panel: PanelId) => `--cs-under-${PANEL_SIDES[panel]}`;

/** The class for a scroller at main's foot: it ends in a spacer as tall as what the bottom panel
 *  covers (`src/index.css`), so its last row scrolls into view above the panel. None while
 *  nothing covers main. */
export const UNDER_PANEL_PAD = "cs-under-bottom-pad";

/** Each panel's name, as its Settings row and its menus read it. */
export const PANEL_LABELS: Readonly<Record<PanelId, string>> = {
  nav: "Sidebar",
  right: "Right panel",
  bottom: "Bottom slot",
};

/** What each mode reads for `panel`: over is the same for all, push names the way main moves. */
export function panelModeLabel(panel: PanelId, mode: PanelMode): string {
  if (mode === "over") return "Opens over main";
  return PANEL_SIDES[panel] === "bottom" ? "Pushes main up" : "Pushes main aside";
}

const isPanel = (key: string): key is PanelId => (PANELS as readonly string[]).includes(key);
const isMode = (value: unknown): value is PanelMode =>
  (PANEL_MODES as readonly unknown[]).includes(value);

/** `raw` as saved settings, keeping only valid parts of known panels: a corrupted save reads as
 *  the defaults, never a panel with no mode. */
export function resolvePanelSettings(raw: unknown): PanelSettings {
  if (!raw || typeof raw !== "object") return {};
  const out: PanelSettings = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isPanel(key) || !value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    const part: Partial<PanelBehaviour> = {};
    if (isMode(v.mode)) part.mode = v.mode;
    if (typeof v.visible === "boolean") part.visible = v.visible;
    if (v.size === null || (typeof v.size === "number" && Number.isFinite(v.size))) {
      part.size = v.size;
    }
    if (typeof v.fullscreen === "boolean") part.fullscreen = v.fullscreen;
    if (Object.keys(part).length > 0) out[key] = part;
  }
  return out;
}

/** `panel`'s behaviour: what is saved for it over its defaults. */
export function panelBehaviour(saved: PanelSettings | undefined, panel: PanelId): PanelBehaviour {
  return { ...PANEL_DEFAULTS[panel], ...resolvePanelSettings(saved)[panel] };
}

export function panelMode(saved: PanelSettings | undefined, panel: PanelId): PanelMode {
  return panelBehaviour(saved, panel).mode;
}

/** `saved` with `part` set on `panel`, the rest kept. */
export function withPanelPart(
  saved: PanelSettings | undefined,
  panel: PanelId,
  part: Partial<PanelBehaviour>,
): PanelSettings {
  const all = resolvePanelSettings(saved);
  return { ...all, [panel]: { ...all[panel], ...part } };
}

/** `saved` with `panel`'s mode set to `mode`, the rest kept. */
export function withPanelMode(
  saved: PanelSettings | undefined,
  panel: PanelId,
  mode: PanelMode,
): PanelSettings {
  return withPanelPart(saved, panel, { mode });
}

/** How a shown panel and main share the row or column they are in. */
export interface PanelLayout {
  /** Main's own style. */
  main: CSSProperties;
  /** The panel's own style. */
  panel: CSSProperties;
  /** How much of main the panel covers, for main's scrollers (see {@link UNDER_PANEL_PAD}): on
   *  main's style, and on any layer that draws main's content outside main. Empty while the panel
   *  covers nothing. */
  covers: CSSProperties;
  /** How far the panel's edge sits from its place in the flow, over the panel (a CSS length), or
   *  null where it stays put. */
  edgeOffset: string | null;
}

/**
 * The one layout of a shown panel beside main, for either mode. `share` is main's share of the
 * row or column (a CSS number); `size` is the panel's length (a CSS length, its floor included).
 * Push: main and the panel split the length by `share`. Over: main keeps the whole length and the
 * panel lies over main's end at `size`; its edge moves out with it. Main is its own stacking
 * context, so nothing it layers (an overlay, a corner card) draws out over the panel, and the panel
 * paints above it. Hidden, a panel lays out the same in both modes, so its caller keeps its own
 * layout.
 */
export function panelLayout(
  panel: PanelId,
  mode: PanelMode,
  { share, size }: { share: string; size: string },
): PanelLayout {
  if (mode === "push") {
    return {
      main: { flex: share },
      panel: { flex: `calc(1 - ${share})` },
      covers: {},
      edgeOffset: null,
    };
  }
  const covers = { [underPanelVar(panel)]: size } as CSSProperties;
  return {
    main: { flex: "1 1 0", isolation: "isolate", ...covers },
    // The edge pulls back over main by the panel's length and the panel follows it in the flow, on
    // a layer above main's.
    panel: { flex: `0 0 ${size}`, position: "relative", zIndex: 1 },
    covers,
    edgeOffset: size,
  };
}
