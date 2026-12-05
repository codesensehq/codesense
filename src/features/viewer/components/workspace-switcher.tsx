// SPDX-License-Identifier: MIT
/**
 * An area's workspace ▾, at the start of its top-left tile's tab row (`switcherTileOf`), and
 * heading its empty state: the shown workspace's name as its strip chip names it (with the chip's
 * never-saved mark) and ▾, or "Pick a workspace" with nothing bound. It opens a picker below
 * itself: a Find field over a listbox of the workspaces the strip lists, in its order. The one
 * this area shows reads "here" and one another area shows "In ‹Area›": both take arrow focus, read
 * as unavailable and can't be picked. Picking one shows it in the area and focuses it; the one
 * shown before stays open. Whenever no row can be picked the picker offers Open workspace… and
 * Start agent…. Esc closes it back to the ▾.
 *
 * It is the area's F6 entry, and while focus is anywhere in the area it draws a 3px bar. ⌘K's
 * "‹Area› pane: change workspace…" opens it through `area-switcher-opener`.
 *
 * Every non-primary area draws it, from its id and its frame's name alone: nothing here names one.
 */
import { ChevronDown } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { startAgentInTeam } from "@/features/weft/lib/open-fresh-agent";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { useUiStore } from "@/shared/stores/ui-store";
import type { Workspace } from "@/shared/stores/viewer-store";
import {
  focusedLandmarkStop,
  registerLandmarkEntry,
  subscribeLandmarkFocus,
} from "@/shared/tiling/landmarks";

import { placeInArea } from "@/features/shell/lib/right-area";
import { areaLandmark } from "@/features/shell/slots/slot-areas";
import { frameLabelOf } from "@/features/shell/slots/slot-frame";
import { useBoundWorkspace, useShownElsewhere } from "@/features/shell/slots/use-area-state";

import { registerAreaSwitcherOpener } from "../lib/area-switcher-opener";
import { isPickable, slotPickerItems, type SlotPickerRow } from "../lib/slot-picker-items";
import { syncStripSlots } from "../stores/strip-slots-store";
import { UnsavedName, joinName, useUnsaved } from "./open-work-strip";
import { pillLabelNow, usePillLabel } from "./workspace-pill";

const TRIGGER_CLASS =
  "relative flex h-6 max-w-64 shrink-0 items-center gap-1 rounded-[6px] pr-1.5 pl-2.5 text-xs text-muted-foreground whitespace-nowrap hover:bg-foreground/[0.07] focus-visible:outline-2 focus-visible:-outline-offset-2 data-[state=open]:bg-accent/60";

export function WorkspaceSwitcher({
  area,
  label,
  teamKey,
}: {
  /** The area's id, as it registers. */
  area: string;
  /** The area's name, as its frame reads it ("Right"). */
  label: string;
  teamKey: string;
}) {
  const workspaces = useTeamWorkspaces(teamKey);
  const shown = useBoundWorkspace(area, teamKey);
  const shownElsewhere = useShownElsewhere(area, teamKey);
  // Read as it draws: the other frames' names are theirs to register.
  const elsewhere = new Map([...shownElsewhere].map(([id, other]) => [id, frameLabelOf(other)]));
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A pick moves focus into the area, so closing then leaves focus where the pick put it.
  const picked = useRef(false);
  const stopOfArea = areaLandmark(area, false);

  useEffect(
    () =>
      registerAreaSwitcherOpener(area, () => {
        triggerRef.current?.focus();
        setOpen(true);
      }),
    [area],
  );
  // Drawn in a tile's row, the ▾ is its area's F6 entry.
  useEffect(() => {
    const el = triggerRef.current;
    return el ? registerLandmarkEntry(stopOfArea, el) : undefined;
  }, [stopOfArea, shown]);

  const stop = useSyncExternalStore(subscribeLandmarkFocus, focusedLandmarkStop);
  // The open picker is the area's too, though it draws outside every stop.
  const focused = open || stop === stopOfArea;

  const close = useCallback((afterPick: boolean) => {
    picked.current = afterPick;
    setOpen(false);
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    setOpen(true);
  };

  const triggerProps = { ref: triggerRef, focused, onKeyDown, label };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {shown ? (
            <ShownTrigger workspace={shown} {...triggerProps} />
          ) : (
            <EmptyTrigger {...triggerProps} />
          )}
        </PopoverTrigger>
        {/* Radix's default side: the picker opens under the ▾, in every area. */}
        <PopoverContent
          align="start"
          data-area-switcher-picker={area}
          className="w-72 gap-1.5 p-1.5"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const content = event.currentTarget as HTMLElement | null;
            content
              ?.querySelector<HTMLElement>("[data-slot-picker-find], [role='listbox'][tabindex]")
              ?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!picked.current) return;
            picked.current = false;
            event.preventDefault();
          }}
        >
          {workspaces.length > 0 ? (
            <Picker
              teamKey={teamKey}
              workspaces={workspaces}
              shownId={shown?.id ?? null}
              elsewhere={elsewhere}
              onPick={(wsId) => void placeInArea(area, teamKey, wsId)}
              close={close}
            />
          ) : (
            <NothingOpen teamKey={teamKey} close={close} heading="No workspaces are open." />
          )}
          {/* The panel's own rows (full screen, over or push, show and hide) mount here, below
            the workspace rows, once they are one reusable list. */}
          <AreaPanelRows area={area} />
        </PopoverContent>
      </Popover>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
    </>
  );
}

/** The mount point for the area's panel rows in the ▾'s menu: none yet. The panel menu's shared
 *  item list (`PanelMenuItems`, beside `panel-mode-menu.tsx`) renders here once it lands. */
function AreaPanelRows(_props: { area: string }) {
  return null;
}

interface TriggerProps {
  ref: Ref<HTMLButtonElement>;
  focused: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  label: string;
}

/** The ▾ naming the shown workspace as its chip does. Radix's trigger props pass through. */
function ShownTrigger({ workspace, ...props }: TriggerProps & { workspace: Workspace }) {
  const name = usePillLabel(workspace);
  const unsaved = useUnsaved(workspace);
  return (
    <TriggerButton
      {...props}
      ariaLabel={`${props.label} pane: ${joinName(name, unsaved && "unsaved")} workspace. Change workspace`}
    >
      <span className="flex min-w-0 items-center gap-1 font-medium text-foreground">
        <UnsavedName label={name} unsaved={unsaved} />
      </span>
    </TriggerButton>
  );
}

function EmptyTrigger(props: TriggerProps) {
  return (
    <TriggerButton {...props} ariaLabel={`${props.label} pane: no workspace. Pick a workspace`}>
      <span className="truncate font-medium text-foreground">Pick a workspace</span>
    </TriggerButton>
  );
}

function TriggerButton({
  ref,
  focused,
  ariaLabel,
  label: _label,
  children,
  ...rest
}: TriggerProps & { ariaLabel: string; children: ReactNode }) {
  return (
    <button
      type="button"
      ref={ref}
      {...rest}
      data-area-switcher=""
      data-area-focused={focused ? "true" : undefined}
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      title={ariaLabel}
      className={TRIGGER_CLASS}
    >
      {focused && (
        <span
          aria-hidden
          className="absolute top-1 bottom-1 left-0.5 w-[3px] rounded-full bg-ring"
        />
      )}
      {children}
      <ChevronDown aria-hidden size={12} className="shrink-0" data-area-switcher-chevron="" />
    </button>
  );
}

/** Reads `ws`'s chip name into `onLabel`: names are hooks, one per workspace. */
function LabelReader({
  workspace,
  onLabel,
}: {
  workspace: Workspace;
  onLabel: (id: string, label: string) => void;
}) {
  const label = usePillLabel(workspace);
  useEffect(() => onLabel(workspace.id, label), [onLabel, workspace.id, label]);
  return null;
}

function Picker({
  teamKey,
  workspaces,
  shownId,
  elsewhere,
  onPick,
  close,
}: {
  teamKey: string;
  workspaces: readonly Workspace[];
  shownId: string | null;
  /** The workspaces other areas show, each by that area's name. */
  elsewhere: ReadonlyMap<string, string>;
  onPick: (wsId: string) => void;
  close: (afterPick: boolean) => void;
}) {
  const id = useId();
  // Read now so the rows draw on the first render; each reader then keeps its name current.
  const [labels, setLabels] = useState<ReadonlyMap<string, string>>(
    () => new Map(workspaces.map((ws) => [ws.id, pillLabelNow(ws)])),
  );
  const onLabel = useCallback(
    (wsId: string, label: string) =>
      setLabels((prev) => (prev.get(wsId) === label ? prev : new Map(prev).set(wsId, label))),
    [],
  );
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | null>(null);

  const openIds = useMemo(() => workspaces.map((ws) => ws.id), [workspaces]);
  const byId = useMemo(() => new Map(workspaces.map((ws) => [ws.id, ws])), [workspaces]);
  const slots = useMemo(() => syncStripSlots(teamKey, openIds), [teamKey, openIds]);
  const rowsFor = (q: string) => slotPickerItems({ slots, labels, shownId, elsewhere, query: q });
  const rows = rowsFor(query);
  const pickable = rows.filter(isPickable);
  const noMatch = rows.length === 0 && query !== "";
  // Every row takes arrow focus, the unavailable ones too; only a pickable one is picked.
  const activeRow = rows.find((row) => row.id === active);

  const pick = (wsId: string) => {
    close(true);
    onPick(wsId);
  };

  const move = (step: 1 | -1) => {
    if (rows.length === 0) return;
    const at = activeRow ? rows.indexOf(activeRow) : step > 0 ? -1 : rows.length;
    setActive(rows[(at + step + rows.length) % rows.length].id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      // Enter confirming an input method's candidate isn't a pick (WebKit sends it as 229).
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      const target = activeRow ?? pickable[0];
      if (target && isPickable(target)) pick(target.id);
    }
  };

  const optionId = (wsId: string) => `${id}-option-${openIds.indexOf(wsId)}`;
  const activeOption = activeRow ? optionId(activeRow.id) : undefined;

  // Focus stays in Find, so the listbox scrolls the active row into view itself.
  const listboxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rowEls = Array.from(listboxRef.current?.children ?? []);
    rowEls.find((el) => el.id === activeOption)?.scrollIntoView?.({ block: "nearest" });
  }, [activeOption]);

  return (
    <>
      {workspaces.map((ws) => (
        <LabelReader key={ws.id} workspace={ws} onLabel={onLabel} />
      ))}
      <input
        type="text"
        role="combobox"
        data-slot-picker-find=""
        aria-label="Find a workspace"
        aria-expanded={rows.length > 0}
        aria-controls={`${id}-listbox`}
        aria-autocomplete="list"
        aria-activedescendant={activeOption}
        placeholder="Find a workspace"
        value={query}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          setActive(rowsFor(next).find(isPickable)?.id ?? null);
        }}
        onKeyDown={onKeyDown}
        className="h-7 w-full rounded border border-input bg-transparent px-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <div id={`${id}-heading`} className="px-1.5 pt-1 text-[11px] text-muted-foreground">
        Open now
      </div>
      <div
        ref={listboxRef}
        id={`${id}-listbox`}
        role="listbox"
        aria-labelledby={`${id}-heading`}
        className="flex max-h-72 flex-col overflow-y-auto"
      >
        {rows.map((row) => {
          const workspace = byId.get(row.id);
          return (
            workspace && (
              <PickerRow
                key={row.id}
                id={optionId(row.id)}
                row={row}
                workspace={workspace}
                active={row.id === activeRow?.id}
                onPick={() => pick(row.id)}
              />
            )
          );
        })}
      </div>
      {/* Always mounted and in the accessibility tree, so the line is read out when a query
        comes to match nothing; while empty it takes no space. */}
      <p role="status" className={noMatch ? "px-1.5 text-xs text-muted-foreground" : "sr-only"}>
        {noMatch ? "No open workspace matches." : ""}
      </p>
      {/* Nothing here can be picked: where another workspace comes from. */}
      {query === "" && pickable.length === 0 && (
        <NothingOpen teamKey={teamKey} close={close} heading="No other workspace is open." />
      )}
    </>
  );
}

const ROW_CLASS =
  "flex h-7 shrink-0 cursor-default items-center gap-2 rounded px-1.5 text-sm text-foreground aria-disabled:text-muted-foreground aria-selected:bg-accent hover:bg-accent/60 aria-disabled:hover:bg-transparent";

function PickerRow({
  id,
  row,
  workspace,
  active,
  onPick,
}: {
  id: string;
  row: SlotPickerRow;
  workspace: Workspace;
  active: boolean;
  onPick: () => void;
}) {
  const unsaved = useUnsaved(workspace);
  const where = row.here ? "here" : row.elsewhere;
  const pickable = isPickable(row);
  return (
    <div
      id={id}
      role="option"
      // Named as its chip is: the name, unsaved, then where it shows.
      aria-label={joinName(row.label, unsaved && "unsaved", where)}
      data-slot-picker-row={row.id}
      aria-selected={active}
      aria-disabled={!pickable || undefined}
      // Keeps focus in the Find field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={pickable ? onPick : undefined}
      className={ROW_CLASS}
    >
      <span data-slot-picker-name="" className="flex min-w-0 flex-1 items-center gap-1">
        <UnsavedName label={row.label} unsaved={unsaved} />
      </span>
      {where && <span className="text-xs text-muted-foreground">{where}</span>}
    </div>
  );
}

/** With nothing to pick: says so (`heading`) and offers the empty area's two actions, as options. */
function NothingOpen({
  teamKey,
  close,
  heading,
}: {
  teamKey: string;
  close: (afterPick: boolean) => void;
  heading: string;
}) {
  const id = useId();
  const setWorkspacePaletteOpen = useUiStore((s) => s.setWorkspacePaletteOpen);
  // `movesFocus`: the palette takes focus; a starting agent may never, so focus goes back.
  const actions = [
    { label: "Open workspace…", movesFocus: true, run: () => setWorkspacePaletteOpen(true) },
    { label: "Start agent…", movesFocus: false, run: () => void startAgentInTeam(teamKey) },
  ];
  const [active, setActive] = useState(0);
  const run = (i: number) => {
    close(actions[i].movesFocus);
    actions[i].run();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + actions.length) % actions.length);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      run(active);
    }
  };
  return (
    <>
      <p id={`${id}-heading`} className="px-1.5 pt-1 text-xs text-muted-foreground">
        {heading}
      </p>
      <div
        role="listbox"
        tabIndex={0}
        aria-labelledby={`${id}-heading`}
        aria-activedescendant={`${id}-option-${active}`}
        onKeyDown={onKeyDown}
        className="flex flex-col rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {actions.map((action, i) => (
          <div
            key={action.label}
            id={`${id}-option-${i}`}
            role="option"
            aria-selected={i === active}
            onClick={() => run(i)}
            className={ROW_CLASS}
          >
            {action.label}
          </div>
        ))}
      </div>
    </>
  );
}
