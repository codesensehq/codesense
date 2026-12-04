// SPDX-License-Identifier: MIT
import { OwningScopeProvider } from "@/shared/lib/warm-scopes";
import { AgentsList } from "@/features/viewer/components/agents-list";
import { agentsListId } from "@/features/viewer/lib/agents-list-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";
import { dockWidth } from "../slots/dock-slot-host";
import { SLOT_REGISTRY } from "../slots/slot-registry";

/**
 * The Agents list beside the bottom slot, outside it: the built-in list at the dock's saved width,
 * folded by the list's own hide control and the strip's Agents control. An F6 stop after the
 * slot's tiles. It has no resize edge and shows no dock page an org has chosen.
 */
export function BottomAgentsDock({ teamKey }: { teamKey: string }) {
  const collapsed = useViewerStore((s) => s.workspacePanelCollapsed);
  const width = dockWidth(useViewerStore((s) => s.workspacePanelWidth ?? undefined));
  const landmark = useLandmark("dock", !collapsed);
  return (
    <OwningScopeProvider scope={teamKey}>
      <div
        data-surface="sidebar"
        role="region"
        aria-label="Agents"
        ref={landmark}
        id={agentsListId(teamKey)}
        data-testid="agents-dock"
        tabIndex={-1}
        className="relative flex min-h-0 shrink-0 flex-col border-r border-[var(--cs-sidebar-border,var(--border))] bg-[var(--cs-sidebar-bg,var(--background))] outline-none"
        style={{ width, display: collapsed ? "none" : undefined }}
      >
        <AgentsList teamKey={teamKey} visible narrow={width < SLOT_REGISTRY.dock.narrowBelowPx} />
      </div>
    </OwningScopeProvider>
  );
}
