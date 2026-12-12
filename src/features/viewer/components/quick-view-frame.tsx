// SPDX-License-Identifier: MIT
import { X } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";

import { Button } from "@/components/ui/button";
import { ROW_POPUP_ATTR, isCmdW } from "@/shared/lib/focus-utils";
import { appPopoverBounds } from "@/shared/lib/popover-bounds";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { ScopedPortal } from "@/shared/lib/warm-scopes";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";

import { QUICK_VIEW_TRIGGER_ATTR, closeQuickView } from "../lib/quick-view-store";
import { useRowPopover, type PopoverSize } from "./agents-popover";
import { Kbd } from "./worktree-editor/editor-states";

const GAP = 8;
const WIDTH = 620;
/** Where the view sits with no left column on screen. */
const FALLBACK_LEFT = 264;

/** The view's left edge: just right of the left column, as the agent list's popover sits. */
function besideLeftColumn(): number {
  // The shown team's column: a warm team kept hidden has one too.
  const column = queryShown('[data-slot-id="file-nav"]');
  const right = column?.getBoundingClientRect().right ?? 0;
  return right > 0 ? right + GAP : FALLBACK_LEFT;
}

/** A row popup's own size: where its resized size is remembered on this Mac, the size it opens
 *  at before any resize (its body's height), and the least a resize leaves it. */
export interface RowPopupSize {
  storageKey: string;
  defaultSize: PopoverSize;
  minSize: PopoverSize;
  /** Its height past its body until measured (header, banner, footer). */
  chromePx?: number;
}

interface QuickViewFrameProps {
  name: string;
  /** Its accessible name; default "Quick view of ‹name›". */
  label?: string;
  detail: ReactNode;
  icon: ReactNode;
  /** A line above the header (an agent's question). */
  banner?: ReactNode;
  /** What sits under the header, outside the body a row popup sizes: an agent's facts line, an
   *  offline note. */
  subhead?: ReactNode;
  /** False when a row popup has no body worth its size (an agent's CLI with no live terminal):
   *  it fits what it holds. */
  sizedBody?: boolean;
  /** Controls of its own in the header, before the pill (an agent's Chat | CLI switch). */
  actions?: ReactNode;
  pill?: string;
  /** The primary button's label; ↵ runs it too. Unset (an agent with no tab to go to), the
   *  frame has no primary. */
  primary?: string;
  onPrimary?: () => void;
  /** The footer's line before the keys. */
  note?: ReactNode;
  /** Closes it: default the store's, for a host that keeps no state of its own. `restoreFocus`
   *  is true for Esc, ⌘W and Close, false for a press outside. */
  onClose?: (restoreFocus: boolean) => void;
  /** True when this Esc belongs to what has focus inside (a draft, a terminal), not the frame. */
  keepEscape?: (frame: HTMLElement) => boolean;
  /** The frame's element, for a body that moves focus within it or listens on it. */
  frameRef?: RefObject<HTMLDivElement | null>;
  testId?: string;
  /** More attributes on the frame (a terminal popup's marker). */
  frameAttrs?: Record<string, string | undefined>;
  /** The frame's own look on top of the shared one (an agent keeps its overlay surface). */
  className?: string;
  /** The row it was opened from. With `size`, the frame is that row's popup (`useRowPopover`):
   *  beside the row, following it as the list scrolls, with the arrow and the resize grip. */
  anchor?: HTMLElement | null;
  /** A row popup's own size, remembered across opens. */
  size?: RowPopupSize;
  children: ReactNode;
}

/**
 * The quick view's frame, the same for every kind of thing it shows: focused when it opens, with
 * a header (its icon, name and a line under it, `actions`, an optional pill, the primary button
 * and Close) over its body, and a footer naming the keys. ↵ on the frame runs the primary, Esc
 * anywhere not taken closes it, and a press outside closes it. A row's popup (`anchor` and
 * `size`, the Agents pane's chat and CLI) sits beside its row at its own size; anything else is a
 * sheet beside the left column. Its host renders it while the store's target is its thing.
 */
export function QuickViewFrame(props: QuickViewFrameProps) {
  const { anchor, size } = props;
  return anchor && size ? (
    <RowPopupFrame {...props} anchor={anchor} size={size} />
  ) : (
    <SheetFrame {...props} />
  );
}

/** A row's popup: placed, sized, closed and resized by `useRowPopover`, the one place that does
 *  it for a row. */
function RowPopupFrame({
  anchor,
  size,
  onClose = closeQuickView,
  keepEscape,
  frameRef,
  sizedBody = true,
  ...parts
}: QuickViewFrameProps & { anchor: HTMLElement; size: RowPopupSize }) {
  const { dialogRef, bodyRef, place, shown, gripProps, gripHint, arrowProps, onMouseDown } =
    useRowPopover({
      anchor,
      onClose,
      storageKey: size.storageKey,
      defaultSize: size.defaultSize,
      minSize: size.minSize,
      chromePx: size.chromePx,
      bounds: appPopoverBounds,
      keepEscape,
    });
  // Its host focuses it, in an effect: focus moving in from a layout effect would read to the
  // popup it replaces (a switch between an agent's chat and CLI) as focus leaving, closing both.
  useLayoutEffect(() => {
    if (frameRef) frameRef.current = dialogRef.current;
  }, [dialogRef, frameRef]);
  return (
    <ScopedPortal container={document.body}>
      <FrameParts
        {...parts}
        ref={dialogRef}
        bodyRef={sizedBody ? bodyRef : undefined}
        style={{ top: place?.top ?? 0, left: place?.left ?? 0, width: shown.width }}
        bodyStyle={sizedBody ? { height: shown.height } : undefined}
        onClose={onClose}
        onMouseDown={onMouseDown}
        arrow={<span {...arrowProps} />}
        grip={
          <div
            className="ag-quick-send-grip"
            data-testid={`${parts.testId ?? "quick-view"}-grip`}
            {...gripProps}
          >
            <span id={gripHint.id} hidden>
              {gripHint.text}
            </span>
          </div>
        }
      />
    </ScopedPortal>
  );
}

/** A sheet beside the left column, the window's height. */
function SheetFrame({
  onClose = closeQuickView,
  keepEscape,
  frameRef,
  anchor,
  size: _size,
  sizedBody: _sizedBody,
  ...parts
}: QuickViewFrameProps) {
  const ownRef = useRef<HTMLDivElement>(null);
  const ref = frameRef ?? ownRef;
  const closeRef = useRef(onClose);
  const keepRef = useRef(keepEscape);
  useLayoutEffect(() => {
    closeRef.current = onClose;
    keepRef.current = keepEscape;
  });
  // Placed once, when it opens: beside the column as it is then.
  const [left] = useState(besideLeftColumn);
  // The arrow's height: the row's middle, kept inside the frame's corners.
  const [arrowTop] = useState(() => {
    const row = anchor?.isConnected ? anchor.getBoundingClientRect() : null;
    return row && row.height > 0 ? Math.max(24, row.top + row.height / 2 - 6) : null;
  });

  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, [ref]);

  // A press anywhere else closes it, as the agent popover does; a peek trigger decides itself.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (!at || ref.current?.contains(at) || at.closest(`[${QUICK_VIEW_TRIGGER_ATTR}]`)) return;
      closeRef.current(false);
    };
    // A body that takes Esc for itself (a terminal) marks it handled, or says so (`keepEscape`);
    // an Esc that ends an IME composition belongs to the composition.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const frame = ref.current;
      if (frame && keepRef.current?.(frame)) return;
      e.preventDefault();
      closeRef.current(true);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [ref]);

  return (
    <ScopedPortal container={document.body}>
      {arrowTop !== null && (
        <span
          aria-hidden
          data-testid="quick-view-arrow"
          className="pointer-events-none fixed z-[61] size-3 rotate-45 border-b border-l border-border bg-background"
          style={{ left: left - 6, top: arrowTop }}
        />
      )}
      <FrameParts
        {...parts}
        ref={ref}
        style={{
          left,
          top: 12,
          bottom: 12,
          width: `min(${WIDTH}px, calc(100vw - ${left + 16}px))`,
        }}
        onClose={(restoreFocus) => closeRef.current(restoreFocus)}
      />
    </ScopedPortal>
  );
}

/** The frame itself, wherever it is placed: the dialog, its header, body and footer. */
function FrameParts({
  ref,
  bodyRef,
  style,
  bodyStyle,
  onClose,
  onMouseDown,
  subhead,
  arrow,
  grip,
  name,
  label = `Quick view of ${name}`,
  detail,
  icon,
  banner,
  actions,
  pill,
  primary,
  onPrimary,
  note,
  testId = "quick-view",
  frameAttrs,
  className,
  children,
}: Omit<
  QuickViewFrameProps,
  "onClose" | "keepEscape" | "frameRef" | "anchor" | "size" | "sizedBody"
> & {
  ref: RefObject<HTMLDivElement | null>;
  bodyRef?: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
  bodyStyle?: CSSProperties;
  onClose: (restoreFocus: boolean) => void;
  /** A row popup's press inside it, which its outside-press close reads (`useRowPopover`). */
  onMouseDown?: () => void;
  arrow?: ReactNode;
  grip?: ReactNode;
}) {
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      data-testid={testId}
      // A row popup: ⌘W closes it, and while focus is inside only a few app shortcuts fire, so
      // none reaches the tiles behind it.
      {...{ [ROW_POPUP_ATTR]: "" }}
      {...frameAttrs}
      className={`fixed z-40 flex flex-col rounded-xl border border-border bg-background shadow-2xl outline-none ${grip ? "" : "overflow-hidden"} ${className ?? ""}`}
      style={style}
      onMouseDown={onMouseDown}
      onKeyDown={(e) => {
        // ⌘W closes it, focus back to where it came from; nothing behind it hears the chord.
        if (isCmdW(e)) {
          e.preventDefault();
          e.stopPropagation();
          onClose(true);
          return;
        }
        // ↵ or ⌘↵ on the frame itself runs the primary; a key inside the body is the body's.
        // ⌥↵ is kept for picking a group.
        if (e.key === "Enter" && !e.altKey && e.target === ref.current && onPrimary) {
          e.preventDefault();
          onPrimary();
        }
      }}
    >
      {arrow}
      {banner}
      <div className="flex items-center gap-2 border-b border-border py-2 pr-2 pl-3.5">
        {icon}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-semibold">{name}</div>
          <div
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={typeof detail === "string" ? detail : undefined}
          >
            {detail}
          </div>
        </div>
        {actions}
        {pill && (
          <span className="rounded-full border border-border px-1.5 text-[10.5px] leading-[17px] font-semibold text-muted-foreground">
            {pill}
          </span>
        )}
        {primary && onPrimary && (
          <Button size="sm" data-primary onClick={onPrimary}>
            {primary}
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Close (Esc)"
          title="Close · Esc"
          onClick={() => onClose(true)}
        >
          <X />
        </Button>
      </div>
      {subhead}
      {bodyStyle ? (
        // A row popup's body is its own size (the part a resize changes), never the rest's.
        <div
          ref={bodyRef}
          className="qv-sized-body min-h-0 flex-none overflow-hidden"
          style={bodyStyle}
        >
          {children}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      )}
      <div
        className={`flex items-center gap-2 border-t border-border py-2 pl-3 text-[11.5px] text-muted-foreground ${grip ? "pr-6" : "pr-3"}`}
      >
        {typeof note === "string" ? <span>{note}</span> : note}
        <span className="ml-auto">
          {primary && onPrimary && (
            <>
              <Kbd>{formatKeystrokeDisplay("Enter")}</Kbd> {primary} ·{" "}
            </>
          )}
          <Kbd>Esc</Kbd> Close
        </span>
      </div>
      {grip}
    </div>
  );
}
