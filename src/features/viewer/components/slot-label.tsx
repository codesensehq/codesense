// SPDX-License-Identifier: MIT
/**
 * The bottom slot's label, leading the strip's row: BOTTOM, the shown workspace's name as its
 * strip chip names it (with the chip's never-saved mark), and ▾. It opens a picker above itself:
 * a Find field over a listbox of the workspaces the strip lists, in its order, with their ⌘n
 * keys. The shown one is marked "here" and isn't picked. Picking one shows it in the slot and
 * focuses it, as a strip click does; the one shown before stays open. With nothing open the
 * picker offers the empty slot's two actions. Esc closes it back to the label.
 *
 * While focus is anywhere in the slot (its strip, header, tiles or dock) the label draws a 3px
 * bar. ⌘K's "Bottom slot: change workspace…" opens the picker through `slot-label-picker`.
 *
 * Mounted by the strip's tray with tiles and the bottom slot on and main's slot off, in the main
 * window, so only with a context repo open.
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
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import {
  focusedLandmarkStop,
  subscribeLandmarkFocus,
  type LandmarkStop,
} from "@/shared/tiling/landmarks";

import { useJumpKeyText } from "../hooks/use-shortcut-text";
import { placeInBottomSlot } from "../lib/group-menu";
import { registerSlotLabelOpener } from "../lib/slot-label-picker";
import { slotPickerItems, type SlotPickerRow } from "../lib/slot-picker-items";
import { syncStripSlots } from "../stores/strip-slots-store";
import { NUMBERED, UnsavedName, joinName, useUnsaved } from "./open-work-strip";
import { pillLabelNow, usePillLabel } from "./workspace-pill";

/** The F6 stops that are the bottom slot's: focus in any of them draws the label's bar. */
const SLOT_STOPS: ReadonlySet<LandmarkStop> = new Set([
  "strip",
  "workspace-header",
  "tiles",
  "dock",
]);

const LABEL_CLASS =
  "relative flex h-6 max-w-64 shrink-0 items-center gap-1.5 rounded pr-1.5 pl-3 text-xs text-muted-foreground whitespace-nowrap hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent/60";

export function SlotLabel({ teamKey }: { teamKey: string }) {
  const workspaces = useTeamWorkspaces(teamKey);
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  const shown = workspaces.find((ws) => ws.id === activeId);
  const [open, setOpen] = useState(false);
  const labelRef = useRef<HTMLButtonElement>(null);
  // A pick moves focus into the slot, so closing then leaves focus where the pick put it.
  const picked = useRef(false);

  useEffect(
    () =>
      registerSlotLabelOpener(() => {
        labelRef.current?.focus();
        setOpen(true);
      }),
    [],
  );

  const stop = useSyncExternalStore(subscribeLandmarkFocus, focusedLandmarkStop);
  // The open picker is the slot's too, though it draws outside every stop.
  const focused = open || (stop !== null && SLOT_STOPS.has(stop));

  const close = useCallback((afterPick: boolean) => {
    picked.current = afterPick;
    setOpen(false);
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    setOpen(true);
  };

  const labelProps = {
    ref: labelRef,
    focused,
    onKeyDown,
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          {shown ? (
            <ShownLabel workspace={shown} {...labelProps} />
          ) : (
            <EmptyLabel {...labelProps} />
          )}
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          data-slot-label-picker=""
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
              close={close}
            />
          ) : (
            <NothingOpen teamKey={teamKey} close={close} />
          )}
        </PopoverContent>
      </Popover>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
    </>
  );
}

interface LabelProps {
  ref: Ref<HTMLButtonElement>;
  focused: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
}

/** The label naming the shown workspace as its chip does. Radix's trigger props pass through. */
function ShownLabel({ workspace, ...props }: LabelProps & { workspace: Workspace }) {
  const name = usePillLabel(workspace);
  const unsaved = useUnsaved(workspace);
  return (
    <LabelButton
      {...props}
      ariaLabel={`Bottom slot: ${joinName(name, unsaved && "unsaved")}. Change workspace`}
    >
      <span className="flex min-w-0 items-center gap-1 font-semibold text-foreground">
        <UnsavedName label={name} unsaved={unsaved} />
      </span>
    </LabelButton>
  );
}

function EmptyLabel(props: LabelProps) {
  return (
    <LabelButton {...props} ariaLabel="Bottom slot: no workspace. Pick a workspace">
      <span className="truncate font-medium text-foreground">Pick a workspace</span>
    </LabelButton>
  );
}

function LabelButton({
  ref,
  focused,
  ariaLabel,
  children,
  ...rest
}: LabelProps & { ariaLabel: string; children: ReactNode }) {
  return (
    <button
      type="button"
      ref={ref}
      {...rest}
      data-slot-label=""
      data-slot-focused={focused ? "true" : undefined}
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      title={ariaLabel}
      className={LABEL_CLASS}
    >
      {focused && (
        <span
          aria-hidden
          className="absolute top-1.5 bottom-1.5 left-1 w-[3px] rounded-full bg-ring"
        />
      )}
      <span className="text-[11px] tracking-wide">BOTTOM</span>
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
  close,
}: {
  teamKey: string;
  workspaces: readonly Workspace[];
  shownId: string | null;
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
    slotPickerItems({ slots, labels, shownId, numbered: NUMBERED, query: q });
  const rows = rowsFor(query);
  const pickable = rows.filter((row) => !row.here);
  const noMatch = rows.length === 0 && query !== "";
  const activeRow = pickable.find((row) => row.id === active);

  const pick = (wsId: string) => {
    close(true);
    placeInBottomSlot(wsId);
  };

  const move = (step: 1 | -1) => {
    if (pickable.length === 0) return;
    const at = activeRow ? pickable.indexOf(activeRow) : step > 0 ? -1 : pickable.length;
    setActive(pickable[(at + step + pickable.length) % pickable.length].id);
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
      if (target) pick(target.id);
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
          setActive(rowsFor(next).find((row) => !row.here)?.id ?? null);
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
  return (
    <div
      id={id}
      role="option"
      // Named as its chip is: the name, unsaved, then here or its key.
      aria-label={joinName(row.label, unsaved && "unsaved", row.here ? "here" : key)}
      data-slot-picker-row={row.id}
      aria-selected={active}
      aria-disabled={row.here || undefined}
      // Keeps focus in the Find field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={row.here ? undefined : onPick}
      className={ROW_CLASS}
    >
      <span data-slot-picker-name="" className="flex min-w-0 flex-1 items-center gap-1">
        <UnsavedName label={row.label} unsaved={unsaved} />
      </span>
      {row.here ? (
        <span className="text-xs text-muted-foreground">here</span>
      ) : (
        key && <span className="text-xs text-muted-foreground tabular-nums">{key}</span>
      )}
    </div>
  );
}

/** With nothing open: says so and offers the empty slot's two actions, as options. */
function NothingOpen({ teamKey, close }: { teamKey: string; close: (afterPick: boolean) => void }) {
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
        No workspaces are open.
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
