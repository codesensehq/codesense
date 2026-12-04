// SPDX-License-Identifier: MIT
/**
 * A panel's quick mode switch, the right-click menu on its edge: its two modes as a radio group,
 * set through the panel behaviour module as the Settings row and ⌘K set them.
 */
import {
  ContextMenuContent,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
} from "@/components/ui/context-menu";
import {
  PANEL_LABELS,
  PANEL_MODES,
  panelModeLabel,
  type PanelId,
} from "@/shared/lib/panel-behaviour";
import { setPanelMode, usePanelMode } from "@/shared/stores/panel-behaviour";

export function PanelModeMenu({ panel }: { panel: PanelId }) {
  const mode = usePanelMode(panel);
  return (
    <ContextMenuContent data-testid={`panel-mode-menu-${panel}`}>
      <ContextMenuLabel>{PANEL_LABELS[panel]}</ContextMenuLabel>
      <ContextMenuRadioGroup
        value={mode}
        onValueChange={(value) => setPanelMode(panel, value === "push" ? "push" : "over")}
      >
        {PANEL_MODES.map((m) => (
          <ContextMenuRadioItem key={m} value={m}>
            {panelModeLabel(panel, m)}
          </ContextMenuRadioItem>
        ))}
      </ContextMenuRadioGroup>
    </ContextMenuContent>
  );
}
