// SPDX-License-Identifier: MIT
/**
 * The hidden file area's button, at the top row's right end of main's cell, after a divider: "‹n›
 * tabs", with the hide button's icon. It shows the area again, as ⌥⌘B and a nav click do. Its
 * tooltip names ⌥⌘B and lists the tabs the area keeps, and ‹n› counts every one (agents and
 * Settings included). It is a drop target for a dragged tile (`tile-drop-handler.ts`). It is a
 * trailing control of the row, so it never folds.
 */
import { PanelLeft, PanelRight } from "lucide-react";

import { InfoTip } from "@/components/ui/tooltip";
import { useCellTabs } from "@/features/shell/components/use-cell-tabs";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { FILE_AREA_CELL, FILE_AREA_SHOW_ATTR, setFileAreaHidden } from "./file-area";

export function FileAreaShowButton({ teamKey }: { teamKey: string | null }) {
  const tabs = useViewerStore((s) => s.fileArea.tabs);
  const onLeft = useViewerStore((s) => s.fileArea.side === "left");
  const keys = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-file-area"));
  const { view } = useCellTabs(teamKey, FILE_AREA_CELL, "area");
  const count = `${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}`;
  return (
    <div className="flex h-10 flex-shrink-0 items-center" data-testid="file-area-show-group">
      <div className="mx-1.5 h-4 w-px bg-border/70" aria-hidden="true" />
      <InfoTip
        side="bottom"
        label={
          <div className="flex flex-col gap-0.5">
            <span>{`Show file area ${keys}`}</span>
            {tabs.map((key) => (
              <span key={key} className="opacity-70">
                {view.describe(key).fullName ?? view.describe(key).name}
              </span>
            ))}
          </div>
        }
      >
        <button
          type="button"
          {...{ [FILE_AREA_SHOW_ATTR]: "" }}
          data-testid="file-area-show"
          aria-label={`Show file area, ${count}`}
          onClick={() => setFileAreaHidden(false)}
          className="flex h-6 flex-shrink-0 items-center gap-1.5 rounded pl-1.5 pr-2 text-xs text-foreground hover:bg-foreground/5"
        >
          {onLeft ? (
            <PanelLeft size={12} className="text-muted-foreground" aria-hidden />
          ) : (
            <PanelRight size={12} className="text-muted-foreground" aria-hidden />
          )}
          {count}
        </button>
      </InfoTip>
    </div>
  );
}
