// SPDX-License-Identifier: MIT
import { useDashboardProfileStore } from "@/features/dashboard/lib/dashboard-profile";
import { OwningScopeProvider } from "@/shared/lib/warm-scopes";
import { AgentsList } from "@/features/viewer/components/agents-list";
import { agentsListId } from "@/features/viewer/lib/agents-list-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";
import { dockChoice, dockWidth } from "../slots/dock-slot-host";
import { SLOT_REGISTRY } from "../slots/slot-registry";

/**
 * The Agents list beside the bottom slot, outside it: the built-in list at the dock's saved width,
 * folded by the list's own hide control and the strip's Agents control. An F6 stop after the
 * slot's tiles. It has no resize edge and shows no dock page an org has chosen: with one chosen, a
 * line above the list says so, so the page never just disappears.
 */
export function BottomAgentsDock({ teamKey }: { teamKey: string }) {
  const collapsed = useViewerStore((s) => s.workspacePanelCollapsed);
  const width = dockWidth(useViewerStore((s) => s.workspacePanelWidth ?? undefined));
  const landmark = useLandmark("dock", !collapsed);
  // The choice is the active org profile's; read it again when either changes. The built-in list,
  // the default choice, is what this dock shows anyway.
  useDashboardProfileStore((s) => s.profile);
  useDashboardProfileStore((s) => s.warm);
  useOrgStore((s) => s.activeOrgSlug);
  const choice = dockChoice();
  const pageChosen = !!choice && !(choice.scope === "built-in" && choice.id === "agent-list");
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
        {pageChosen && (
          <p
            role="note"
            data-testid="agents-dock-page-not-here"
            className="shrink-0 px-3 py-1.5 text-[11px] text-muted-foreground"
          >
            <span aria-hidden="true">ⓘ </span>
            Not yet available: your org&apos;s dock page shows in the classic layout.
          </p>
        )}
        <AgentsList teamKey={teamKey} visible narrow={width < SLOT_REGISTRY.dock.narrowBelowPx} />
      </div>
    </OwningScopeProvider>
  );
}
