// SPDX-License-Identifier: MIT
import { X } from "lucide-react";
import { useLayoutEffect, type CSSProperties, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { ROW_POPUP_ATTR, isCmdW } from "@/shared/lib/focus-utils";
import { appPopoverBounds } from "@/shared/lib/popover-bounds";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { ScopedPortal } from "@/shared/lib/warm-scopes";

import { useRowPopover, type PopoverSize } from "./agents-popover";
import { Kbd } from "./worktree-editor/editor-states";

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
  /** Closes it: the host's, which keeps the agent it shows. `restoreFocus` is true for Esc, ⌘W
   *  and Close, false for a press outside, focus moving out or its row scrolling away. */
  onClose: (restoreFocus: boolean) => void;
  /** True when this Esc belongs to what has focus inside (a draft, a terminal), not the frame. */
  keepEscape?: (frame: HTMLElement) => boolean;
  /** The frame's element, for a body that moves focus within it or listens on it. */
  frameRef?: RefObject<HTMLDivElement | null>;
  testId?: string;
  /** More attributes on the frame (a terminal popup's marker). */
  frameAttrs?: Record<string, string | undefined>;
  /** The frame's own look on top of the shared one (an agent keeps its overlay surface). */
  className?: string;
  /** The row it was opened from: the frame sits beside it, following it as the list scrolls,
   *  with an arrow pointing back at it and a resize grip. */
  anchor: HTMLElement;
  /** Its own size, remembered across opens. */
  size: RowPopupSize;
  children: ReactNode;
}

/**
 * The quick look's frame (an agent's chat or CLI): beside the row it came from at its own size,
 * with a header (its icon, name and a line under it, `actions`, an optional pill, the primary
 * button and Close) over its body, and a footer naming the keys. ↵ on the frame runs the primary;
 * Esc, ⌘W, a press outside, focus moving out or its row scrolling away close it. `useRowPopover`
 * places, sizes, closes and resizes it: the one place that does it for a row. Its host focuses it.
 */
export function QuickViewFrame({
  anchor,
  size,
  onClose,
  keepEscape,
  frameRef,
  sizedBody = true,
  ...parts
}: QuickViewFrameProps) {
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
  arrow: ReactNode;
  grip: ReactNode;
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
      className={`fixed z-40 flex flex-col rounded-xl border border-border bg-background shadow-2xl outline-none ${className ?? ""}`}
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
      <div className="flex items-center gap-2 border-t border-border py-2 pr-6 pl-3 text-[11.5px] text-muted-foreground">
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
