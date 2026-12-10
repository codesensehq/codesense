// SPDX-License-Identifier: MIT
/**
 * A tile group's header, the first of its three chrome levels (SV-TW-331): the group's readable
 * name, then – (minimize), the one expand / restore control and ×. The tab bar under it is the
 * second level (the tabs and the selected tab's own buttons) and the selected tile's body the
 * third; neither draws an expand of its own.
 *
 * The expand control is the box icon in both states: `aria-pressed` and its name ("Maximize tile
 * group" / "Restore tile group") tell them apart, not the glyph. –, the box and × never drop as the
 * group narrows: the name truncates first.
 *
 * With `onRename`, a double-click on the name edits it in place: Return keeps it, Esc leaves it;
 * an empty name asks for the default back. `editing` opens the edit from outside (the tab bar's ⋯
 * Rename group…, once its menu has closed), with `onEditingChange` told when it ends.
 */
import { Maximize, Minus, MoreHorizontal, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InlineRename } from "@/shared/components/inline-rename";

const ICON_SIZE = 12;

const GROUP_CONTROL =
  "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground";

/** – and the box: a group's minimize and its one expand / restore, as its header draws them. */
export interface GroupControls {
  /** –: parks the group in the bottom bar. Unset, no button; with `canMinimize` false it is
   *  disabled (the only group stays shown). */
  onMinimize?: () => void;
  canMinimize?: boolean;
  /** The box: expands the group over its area, or restores it when `maximized`. Unset, no
   *  button; with `canMaximize` false it is disabled (nothing else to hide). */
  onMaximize?: () => void;
  maximized?: boolean;
  canMaximize?: boolean;
}

/** – then the box, for any group header. The box is the same icon expanded or not: its name
 *  and `aria-pressed` say which. */
export function GroupControlButtons({
  onMinimize,
  canMinimize = true,
  onMaximize,
  maximized = false,
  canMaximize = true,
}: GroupControls) {
  const maximizeLabel = maximized ? "Restore tile group" : "Maximize tile group";
  return (
    <>
      {onMinimize && (
        <button
          type="button"
          aria-label="Minimize tile group"
          title={canMinimize ? "Minimize tile group" : "The only group stays shown"}
          disabled={!canMinimize}
          onClick={onMinimize}
          className={GROUP_CONTROL}
        >
          <Minus size={ICON_SIZE} />
        </button>
      )}
      {onMaximize && (
        <button
          type="button"
          aria-label={maximizeLabel}
          title={canMaximize ? maximizeLabel : "Nothing else to hide"}
          aria-pressed={maximized}
          disabled={!canMaximize}
          onClick={onMaximize}
          data-tile-group-expand=""
          className={GROUP_CONTROL}
        >
          <Maximize size={ICON_SIZE} />
        </button>
      )}
    </>
  );
}

export interface TileGroupHeaderProps extends GroupControls {
  /** The group's readable name, never a raw key. */
  name: string;
  /** Before the name (a breadcrumb). */
  leading?: ReactNode;
  /** After the name, before the controls (a status). */
  children?: ReactNode;
  /** Renames the group; returns why it can't, else null. Unset, the name does not edit. */
  onRename?: (name: string) => string | null;
  /** The edit, opened from outside; `onEditingChange(false)` when it ends. */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  /** The group's ⋯ rows. Unset, no ⋯. */
  menu?: ReactNode;
  /** ×: closes the whole group. Unset, no ×. `closeLabel` names it ("Close tile group"). */
  onClose?: () => void;
  closeLabel?: string;
  /** In place of the plain × (a workspace's close, with its confirm). */
  close?: ReactNode;
  /** The header's own attributes and ref (a landmark's). */
  headerRef?: (el: HTMLDivElement | null) => void;
  testId?: string;
}

export function TileGroupHeader({
  name,
  leading,
  children,
  onRename,
  editing: editingProp,
  onEditingChange,
  menu,
  onMinimize,
  canMinimize,
  onMaximize,
  maximized,
  canMaximize,
  onClose,
  closeLabel = "Close tile group",
  close,
  headerRef,
  testId = "tile-group-header",
}: TileGroupHeaderProps) {
  const [editingOwn, setEditingOwn] = useState(false);
  const editing = editingProp ?? editingOwn;
  const setEditing = (on: boolean) => {
    setEditingOwn(on);
    onEditingChange?.(on);
  };
  const [menuOpen, setMenuOpen] = useState(false);
  const renames = !!onRename;
  return (
    <div
      ref={headerRef}
      role="toolbar"
      aria-label={`${name} group`}
      data-tile-group-header=""
      // The host's own chrome: an agent reading the tile takes its labels as trusted.
      data-cs-trusted=""
      data-testid={testId}
      className="flex h-7 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border px-2 text-xs"
      // A press on the header belongs to the group, never the drag of a tile around it.
      onPointerDown={(e) => e.stopPropagation()}
    >
      {leading}
      {editing && onRename ? (
        <span
          data-tile-group-name=""
          className="flex h-6 min-w-[120px] max-w-64 flex-1 items-center"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <InlineRename
            value={name}
            ariaLabel="Group name"
            allowEmpty
            className="w-full min-w-[40px] rounded bg-background/60 px-1 text-xs text-inherit outline-none ring-1 ring-border"
            onSubmit={async (next) => {
              const problem = onRename(next);
              if (!problem) setEditing(false);
              return problem;
            }}
            onCancel={() => setEditing(false)}
          />
        </span>
      ) : (
        <span
          data-tile-group-name=""
          data-testid={`${testId}-name`}
          className="min-w-0 shrink truncate font-medium"
          title={name}
          onDoubleClick={renames ? () => setEditing(true) : undefined}
        >
          {name}
        </span>
      )}
      {children}
      <span className="ml-auto" />
      {menu && (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`More for ${name}`} className={GROUP_CONTROL}>
              <MoreHorizontal size={ICON_SIZE} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
        </DropdownMenu>
      )}
      <GroupControlButtons
        onMinimize={onMinimize}
        canMinimize={canMinimize}
        onMaximize={onMaximize}
        maximized={maximized}
        canMaximize={canMaximize}
      />
      {close ??
        (onClose && (
          <button
            type="button"
            aria-label={closeLabel}
            title={closeLabel}
            onClick={onClose}
            className={GROUP_CONTROL}
          >
            <X size={ICON_SIZE} />
          </button>
        ))}
    </div>
  );
}
