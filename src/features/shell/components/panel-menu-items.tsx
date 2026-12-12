// SPDX-License-Identifier: MIT
/**
 * A panel's menu rows, drawn in any Radix menu through its kit (`IdentityMenuKit`): the panel's
 * edge menu draws them in a context menu ({@link PanelModeMenu}), a slot's ▾ menu in a dropdown.
 * Its modes as a radio group, set through the panel behaviour module as the Settings row and ⌘K set
 * them; then what the module does for the panel beyond its mode: full screen, and showing or
 * hiding it, with the key that does the same. Every row acts: full screen is offered only while
 * the panel has a workspace to fill the window with.
 */
import { toggleGlobalPaneFullscreen, useGlobalPaneState } from "@/features/shell/lib/global-panes";
import { RIGHT_AREA, toggleRightArea } from "@/features/shell/lib/right-area";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import {
  CONTEXT_MENU_KIT,
  type IdentityMenuKit,
} from "@/features/viewer/components/agent-identity-menus";
import { PANEL_MODES, panelModeLabel, type PanelId } from "@/shared/lib/panel-behaviour";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { setPanelMode, usePanelMode, usePanelVisible } from "@/shared/stores/panel-behaviour";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

/** One action row past the modes. */
interface PanelActionRow {
  id: string;
  label: string;
  /** The shortcut action whose key does the same. */
  actionId: string;
  run: () => void;
}

/** `panel`'s rows past its modes. The right panel's: full screen while it shows a workspace, and
 *  ⌘J's; the bottom's: full screen. The nav's visibility and full screen don't go through the
 *  module yet, so it has none. */
function usePanelActionRows(panel: PanelId): PanelActionRow[] {
  const shown = usePanelVisible("right");
  const rightFull = useGlobalPaneState("right") === "fullscreen";
  const bottomFull = useGlobalPaneState("bottom") === "fullscreen";
  const bound = useSlotAreas((s) => s.bindings[RIGHT_AREA] != null);
  if (panel === "bottom") {
    return [
      {
        id: "fullscreen",
        label: bottomFull ? "Back to bottom area" : "Full screen",
        actionId: "viewer.toggle-console",
        run: () => toggleGlobalPaneFullscreen("bottom"),
      },
    ];
  }
  if (panel !== "right") return [];
  return [
    ...(bound
      ? [
          {
            id: "fullscreen",
            label: rightFull ? "Back to right area" : "Full screen",
            actionId: "viewer.toggle-right-full-screen",
            run: () => toggleGlobalPaneFullscreen("right"),
          },
        ]
      : []),
    {
      id: "visible",
      label: shown ? "Hide right area" : "Show right area",
      actionId: "viewer.toggle-right-pane",
      run: toggleRightArea,
    },
  ];
}

function ActionRow({ row, kit }: { row: PanelActionRow; kit: IdentityMenuKit }) {
  const keystroke = useEffectiveShortcut(row.actionId);
  return (
    <kit.Item
      onSelect={row.run}
      aria-keyshortcuts={keystroke ? ariaKeyshortcuts(keystroke) : undefined}
    >
      {row.label}
      {keystroke && <kit.Shortcut aria-hidden>{formatKeystrokeDisplay(keystroke)}</kit.Shortcut>}
    </kit.Item>
  );
}

/** `panel`'s menu rows, drawn with `kit` (a context menu's parts by default). */
export function PanelMenuItems({
  panel,
  kit = CONTEXT_MENU_KIT,
}: {
  panel: PanelId;
  kit?: IdentityMenuKit;
}) {
  const mode = usePanelMode(panel);
  const rows = usePanelActionRows(panel);
  return (
    <>
      <kit.RadioGroup
        value={mode}
        onValueChange={(value) => setPanelMode(panel, value === "push" ? "push" : "over")}
      >
        {PANEL_MODES.map((m) => (
          <kit.RadioItem key={m} value={m}>
            {panelModeLabel(panel, m)}
          </kit.RadioItem>
        ))}
      </kit.RadioGroup>
      {rows.length > 0 && <kit.Separator />}
      {rows.map((row) => (
        <ActionRow key={row.id} row={row} kit={kit} />
      ))}
    </>
  );
}
