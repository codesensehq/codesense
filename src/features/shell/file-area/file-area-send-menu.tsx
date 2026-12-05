// SPDX-License-Identifier: MIT
/**
 * The file area's Send to workspace: a row on a file pill's menus (the active tab's ⋯ and a pill's
 * right-click) that opens the list of workspaces, with ⇧⌘S shown on it, and the same list opened
 * by ⇧⌘S under the shown pill with its first row focused. For Settings and machine settings the
 * row is disabled but stays focusable (`aria-disabled`), its key dimmed, with the reason on the
 * line under it, which is also its accessible description. Built from the tab menus' own
 * components (`DropdownMenu`, `KeyedItem`'s row shape); nothing here draws a new kind of menu.
 */
import { useEffect, useId, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

import { FILE_AREA_ATTR } from "./file-area";
import {
  sendFileAreaTab,
  sayWhySendRefused,
  sendRefusalOf,
  takeSendListRequest,
  useSendDestinations,
  useSendListRequest,
  type SendDestination,
} from "./file-area-send";

export const SEND_ACTION_ID = "viewer.send-to-workspace";

/** The Send list's rows: main's workspaces, the one showing marked "here", then the open slots'. */
function SendRows({ teamKey, tabKey }: { teamKey: string; tabKey: string }) {
  const rows = useSendDestinations(teamKey);
  const main = rows.filter((row) => row.group === "main");
  const slots = rows.filter((row) => row.group === "slot");
  const row = (to: SendDestination) => (
    <DropdownMenuItem
      key={`${to.scope}:${to.workspaceId}`}
      onSelect={() => sendFileAreaTab(teamKey, tabKey, to)}
    >
      {to.label}
      {to.here && <DropdownMenuShortcut>here</DropdownMenuShortcut>}
    </DropdownMenuItem>
  );
  if (rows.length === 0) {
    return <DropdownMenuItem aria-disabled="true">No workspace is open</DropdownMenuItem>;
  }
  return (
    <>
      {main.length > 0 && <DropdownMenuLabel>Main</DropdownMenuLabel>}
      {main.map(row)}
      {slots.length > 0 && <DropdownMenuLabel>Slots</DropdownMenuLabel>}
      {slots.map(row)}
    </>
  );
}

/** Send to workspace ▸ for the file pill `tabKey`, in the menu a file pill shows; a tab no
 *  workspace can hold shows it disabled with why. */
export function SendToWorkspaceItem({ teamKey, tabKey }: { teamKey: string; tabKey: string }) {
  const id = useId();
  const keystroke = useEffectiveShortcut(SEND_ACTION_ID);
  const refusal = sendRefusalOf(tabKey);
  const shown = keystroke ? formatKeystrokeDisplay(keystroke) : "";
  if (refusal) {
    // Disabled but focusable: Radix's own `disabled` leaves the arrow keys, so this one is
    // `aria-disabled` and swallows its select.
    return (
      <DropdownMenuItem
        aria-disabled="true"
        aria-describedby={`${id}-reason`}
        data-send-refused=""
        className="flex-wrap opacity-60"
        onSelect={(e) => e.preventDefault()}
      >
        Send to workspace
        {shown && <DropdownMenuShortcut aria-hidden>{shown}</DropdownMenuShortcut>}
        <span id={`${id}-reason`} className="basis-full max-w-64 text-xs text-muted-foreground">
          {refusal}
        </span>
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        aria-keyshortcuts={keystroke ? ariaKeyshortcuts(keystroke) : undefined}
      >
        Send to workspace
        {shown && <DropdownMenuShortcut aria-hidden>{shown}</DropdownMenuShortcut>}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent data-send-menu="">
        <SendRows teamKey={teamKey} tabKey={tabKey} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Puts focus on the first row of the list once it has mounted, as a menu opened by its key does. */
function focusFirstRow(list: HTMLDivElement | null): void {
  if (!list) return;
  requestAnimationFrame(() => {
    if (!list.contains(document.activeElement) || document.activeElement === list) {
      list.querySelector<HTMLElement>("[role='menuitem']")?.focus();
    }
  });
}

/**
 * ⇧⌘S's list: the same rows, open under the shown file pill with the first row focused. It opens
 * on the request (`requestSendList`), anchored to the pill drawn in the area, and Esc hands focus
 * back to that pill. A tab that can't go says why on the status line instead (`sendFileAreaTab`).
 */
export function SendListMenu({ teamKey, tabKey }: { teamKey: string; tabKey: string | null }) {
  const request = useSendListRequest((s) => s.request);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const back = useRef<HTMLElement | null>(null);
  const escaped = useRef(false);
  useEffect(() => {
    if (!request || !tabKey || !takeSendListRequest()) return;
    if (sayWhySendRefused(tabKey)) return;
    // Each tab's body draws the bar too: the one in the shown body is the pill on screen.
    const pill = queryShown(
      `[${FILE_AREA_ATTR}] [data-tile-body][data-tile-shown="true"] [data-tile-tab="${CSS.escape(tabKey)}"] [role="tab"]`,
    );
    const rect = pill?.getBoundingClientRect();
    back.current = pill ?? null;
    setAt({ x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
  }, [request, tabKey]);
  if (!at || !tabKey) return null;
  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (open) return;
        setAt(null);
        // Esc hands focus back to the pill; a pick leaves it where the pick sent it.
        if (escaped.current) requestAnimationFrame(() => back.current?.focus());
        escaped.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden
          className="pointer-events-none fixed h-0 w-0"
          style={{ left: at.x, top: at.y }}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        aria-label="Send to workspace"
        data-send-menu=""
        ref={focusFirstRow}
        onEscapeKeyDown={() => {
          escaped.current = true;
        }}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <SendRows teamKey={teamKey} tabKey={tabKey} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
