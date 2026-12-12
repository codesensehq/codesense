// SPDX-License-Identifier: MIT
/**
 * A panel's quick menu, the right-click menu on its edge: its rows ({@link PanelMenuItems}), set
 * through the panel behaviour module as the Settings row and ⌘K set them.
 */
import { ContextMenuContent, ContextMenuLabel } from "@/components/ui/context-menu";
import { PANEL_LABELS, type PanelId } from "@/shared/lib/panel-behaviour";

import { PanelMenuItems } from "./panel-menu-items";

export function PanelModeMenu({ panel }: { panel: PanelId }) {
  return (
    <ContextMenuContent data-testid={`panel-mode-menu-${panel}`}>
      <ContextMenuLabel>{PANEL_LABELS[panel]}</ContextMenuLabel>
      <PanelMenuItems panel={panel} />
    </ContextMenuContent>
  );
}
