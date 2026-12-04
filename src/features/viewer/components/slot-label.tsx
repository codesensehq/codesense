// SPDX-License-Identifier: MIT
/**
 * A slot's label (`slot`: the bottom's, leading the strip's row, or the right's, heading its
 * column): BOTTOM or RIGHT, the shown workspace's name as its strip chip names it (with the chip's
 * never-saved mark), and ▾. It opens a picker beside itself (above the bottom's, left of the
 * right's): a Find field over a listbox of the workspaces the strip lists, in its order, the
 * bottom's with their ⌘n keys. The one this slot shows reads "here" and the one the other slot
 * shows "In Bottom"/"In Right": both take arrow focus, read as unavailable and can't be picked.
 * Picking one shows it in the slot and focuses it; the one shown before stays open. Whenever no
 * row can be picked the picker offers Open workspace… and Start agent…. Esc closes it back to the
 * label.
 *
 * While focus is anywhere in the slot the label draws a 3px bar. ⌘K's "‹Slot› slot: change
 * workspace…" opens the picker through `slot-label-picker`. The right's label is its slot's F6
 * entry; at rest (`upright`, nothing bound) it is the slot's whole 30px column: no text is
 * drawn sideways (`no-vertical-text.guard`), so there it is the slot's mark and ▾, stacked, its
 * name in its tooltip and accessible name.
 *
 * The bottom's is mounted by the strip's tray with tiles and the bottom slot on and main's slot
 * off, the right's by the workbench's right column, both in the main window and only with a
 * context repo open.
 */
import { ChevronDown, PanelRight } from "lucide-react";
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
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import {
  RIGHT_SLOT_STOP,
  focusedLandmarkStop,
  registerLandmarkEntry,
  subscribeLandmarkFocus,
  type LandmarkStop,
} from "@/shared/tiling/landmarks";

import { placeInRightSlot, RIGHT_AREA } from "@/features/shell/lib/right-area";
import { useBoundWorkspace } from "@/features/shell/slots/use-area-state";

import { useJumpKeyText } from "../hooks/use-shortcut-text";
import { placeInBottomSlot } from "../lib/group-menu";
import { registerSlotLabelOpener, type LabelledSlot } from "../lib/slot-label-picker";
import { isPickable, slotPickerItems, type SlotPickerRow } from "../lib/slot-picker-items";
import { isMainSlot } from "../lib/terminal-column";
import { syncStripSlots } from "../stores/strip-slots-store";
import { NUMBERED, UnsavedName, joinName, useUnsaved } from "./open-work-strip";
import { pillLabelNow, usePillLabel } from "./workspace-pill";

/** What tells one slot's label from the other's: its text, its name, where its picker opens, the
 *  F6 stops whose focus draws its bar, whether its rows show ⌘n keys, the stop whose entry it is
 *  when drawn outside that stop (`entryOf`), the slot whose workspace its picker marks as taken
 *  (`other`), and what a pick does (`place`). */
interface SlotSpec {
  text: string;
  name: string;
  side: "top" | "left";
  stops: ReadonlySet<LandmarkStop>;
  keys: boolean;
  entryOf?: LandmarkStop;
  other: LabelledSlot;
  place: (teamKey: string, workspaceId: string) => void;
}

/** The bottom slot's area id, as main's slot registers it. */
const BOTTOM_AREA = "bottom";

const SLOTS: Record<LabelledSlot, SlotSpec> = {
  bottom: {
    text: "BOTTOM",
    name: "Bottom",
    side: "top",
    stops: new Set(["strip", "workspace-header", "tiles", "dock"]),
    keys: true,
    other: "right",
    place: (_teamKey, workspaceId) => placeInBottomSlot(workspaceId),
  },
  right: {
    text: "RIGHT",
    name: "Right",
    side: "left",
    stops: new Set([RIGHT_SLOT_STOP]),
    keys: false,
    entryOf: RIGHT_SLOT_STOP,
    other: "bottom",
    place: (teamKey, workspaceId) => placeInRightSlot(teamKey, workspaceId),
  },
};

const LABEL_CLASS =
  "relative flex h-6 max-w-64 shrink-0 items-center gap-1.5 rounded pr-1.5 pl-3 text-xs text-muted-foreground whitespace-nowrap hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent/60";

export function SlotLabel({
  teamKey,
  slot = "bottom",
  upright = false,
}: {
  teamKey: string;
  slot?: LabelledSlot;
  /** At rest: the right slot's whole column, read top to bottom. */
  upright?: boolean;
}) {
  const spec = SLOTS[slot];
  const workspaces = useTeamWorkspaces(teamKey);
  const { shownId, other } = useShownIds(slot, teamKey);
  const shown = workspaces.find((ws) => ws.id === shownId);
  const [open, setOpen] = useState(false);
  const labelRef = useRef<HTMLButtonElement>(null);
  // A pick moves focus into the slot, so closing then leaves focus where the pick put it.
  const picked = useRef(false);

  useEffect(
    () =>
      registerSlotLabelOpener(slot, () => {
        labelRef.current?.focus();
        setOpen(true);
      }),
    [slot],
  );
  // A label drawn outside its slot's stop (the right's, above its tiles) is that stop's F6 entry.
  const entryOf = spec.entryOf;
  useEffect(() => {
    const el = labelRef.current;
    if (!entryOf || !el) return;
    return registerLandmarkEntry(entryOf, el);
  }, [entryOf, upright, shown]);

  const stop = useSyncExternalStore(subscribeLandmarkFocus, focusedLandmarkStop);
  // The open picker is the slot's too, though it draws outside every stop.
  const focused = open || (stop !== null && spec.stops.has(stop));

  const close = useCallback((afterPick: boolean) => {
    picked.current = afterPick;
    setOpen(false);
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== (spec.side === "left" ? "ArrowLeft" : "ArrowDown")) return;
    event.preventDefault();
    setOpen(true);
  };

  const labelProps = {
    ref: labelRef,
    focused,
    onKeyDown,
    spec,
    upright,
  };

  const pick = (wsId: string) => spec.place(teamKey, wsId);

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {shown && !upright ? (
            <ShownLabel workspace={shown} {...labelProps} />
          ) : (
            <EmptyLabel {...labelProps} />
          )}
        </PopoverTrigger>
        <PopoverContent
          side={spec.side}
          align="start"
          data-slot-label-picker={slot}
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
              other={other}
              keys={spec.keys}
              onPick={pick}
              close={close}
            />
          ) : (
            <NothingOpen teamKey={teamKey} close={close} heading="No workspaces are open." />
          )}
        </PopoverContent>
      </Popover>
      {slot === "bottom" && <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />}
    </>
  );
}

/** The workspace `slot` shows and the one the other slot shows, with its name: the bottom's is
 *  the foreground's active workspace (main the team view), the right's its bound workspace. */
function useShownIds(
  slot: LabelledSlot,
  teamKey: string,
): { shownId: string | null; other: { id: string; name: string } | null } {
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey] ?? null);
  const mainSlot = useViewerStore(isMainSlot);
  const right = useBoundWorkspace(RIGHT_AREA, teamKey)?.id ?? null;
  // With main a slot too, the bottom is an area of its own and shows its bound workspace.
  const bound = useBoundWorkspace(BOTTOM_AREA, teamKey)?.id ?? null;
  const shown: Record<LabelledSlot, string | null> = {
    bottom: mainSlot ? bound : activeId,
    right,
  };
  const other = SLOTS[slot].other;
  const theirs = shown[other];
  return {
    shownId: shown[slot],
    other: theirs === null ? null : { id: theirs, name: SLOTS[other].name },
  };
}

interface LabelProps {
  ref: Ref<HTMLButtonElement>;
  focused: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  spec: SlotSpec;
  upright: boolean;
}

/** The label naming the shown workspace as its chip does. Radix's trigger props pass through. */
function ShownLabel({ workspace, ...props }: LabelProps & { workspace: Workspace }) {
  const name = usePillLabel(workspace);
  const unsaved = useUnsaved(workspace);
  return (
    <LabelButton
      {...props}
      ariaLabel={`${props.spec.name} slot: ${joinName(name, unsaved && "unsaved")}. Change workspace`}
    >
      <span className="flex min-w-0 items-center gap-1 font-semibold text-foreground">
        <UnsavedName label={name} unsaved={unsaved} />
      </span>
    </LabelButton>
  );
}

function EmptyLabel(props: LabelProps) {
  return (
    <LabelButton {...props} ariaLabel={`${props.spec.name} slot: no workspace. Pick a workspace`}>
      {!props.upright && (
        <span className="truncate font-medium text-foreground">Pick a workspace</span>
      )}
    </LabelButton>
  );
}

/** The right slot's label at rest: its whole column, its mark and ▾ stacked at the top. */
const UPRIGHT_CLASS =
  "relative flex w-full flex-1 flex-col items-center justify-start gap-1 py-3 text-muted-foreground hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[state=open]:bg-accent/60";

function LabelButton({
  ref,
  focused,
  ariaLabel,
  spec,
  upright,
  children,
  ...rest
}: LabelProps & { ariaLabel: string; children: ReactNode }) {
  return (
    <button
      type="button"
      ref={ref}
      {...rest}
      data-slot-label=""
      data-slot-label-at-rest={upright ? "" : undefined}
      data-slot-focused={focused ? "true" : undefined}
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      title={ariaLabel}
      className={upright ? UPRIGHT_CLASS : LABEL_CLASS}
    >
      {focused && (
        <span
          aria-hidden
          className={
            upright
              ? "absolute top-1 right-1.5 left-1.5 h-[3px] rounded-full bg-ring"
              : "absolute top-1.5 bottom-1.5 left-1 w-[3px] rounded-full bg-ring"
          }
        />
      )}
      {upright ? (
        <PanelRight aria-hidden size={14} className="shrink-0" data-slot-label-mark="" />
      ) : (
        <span className="text-[11px] tracking-wide">{spec.text}</span>
      )}
      {children}
      <ChevronDown aria-hidden size={12} className="shrink-0" data-slot-label-chevron="" />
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
  other,
  keys,
  onPick,
  close,
}: {
  teamKey: string;
  workspaces: readonly Workspace[];
  shownId: string | null;
  other: { id: string; name: string } | null;
  /** Whether rows show their ⌘n keys. */
  keys: boolean;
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
  const rowsFor = (q: string) =>
    slotPickerItems({ slots, labels, shownId, other, numbered: keys ? NUMBERED : 0, query: q });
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
  const keyText = useJumpKeyText(row.slot ?? 0);
  const key = row.slot !== null ? keyText : "";
  const unsaved = useUnsaved(workspace);
  const where = row.here ? "here" : row.elsewhere;
  const pickable = isPickable(row);
  return (
    <div
      id={id}
      role="option"
      // Named as its chip is: the name, unsaved, then where it shows or its key.
      aria-label={joinName(row.label, unsaved && "unsaved", where ?? key)}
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
      {where ? (
        <span className="text-xs text-muted-foreground">{where}</span>
      ) : (
        key && <span className="text-xs text-muted-foreground tabular-nums">{key}</span>
      )}
    </div>
  );
}

/** With nothing to pick: says so (`heading`) and offers the empty slot's two actions, as options. */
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
