// SPDX-License-Identifier: MIT
import { Popover as PopoverPrimitive } from "radix-ui";
import { useRef, type ComponentProps, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";
import { carryFocusOwner } from "@/shared/lib/focus-owner";
import { ScopedPortal } from "@/shared/lib/warm-scopes";

/**
 * The notes pane's floats. Drawn from the body, as a tile body is its own stacking
 * context and a float left inside it would paint under the next tile; `.nt-pop` takes
 * the viewer-theme ground from the root, so they still sit on the sheet's surface.
 * Radix owns placement, focus and dismissal.
 */
export const NtPopover = PopoverPrimitive.Root;
export const NtPopoverTrigger = PopoverPrimitive.Trigger;
export const NtPopoverAnchor = PopoverPrimitive.Anchor;

export function NtPopoverContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  align = "end",
  onKeyDown,
  ...props
}: Omit<ComponentProps<typeof PopoverPrimitive.Content>, "ref">): React.JSX.Element {
  const anchorRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      {/* Left in place so focus in the float still counts as in the tile that opened it. */}
      <span ref={anchorRef} hidden />
      <ScopedPortal container={document.body}>
        <PopoverPrimitive.Content
          ref={(el) => carryFocusOwner(anchorRef.current, el)}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          align={align}
          className={cn("nt-pop", className)}
          {...props}
          onKeyDown={(e) => {
            menuArrowKeys(e);
            onKeyDown?.(e);
          }}
        />
      </ScopedPortal>
    </>
  );
}

/** Up/down move focus between a float's rows (buttons marked `data-nt-row`). */
export function menuArrowKeys(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const target = e.target as HTMLElement;
  if (target.closest("textarea, select, input")) return;
  const rows = Array.from(
    e.currentTarget.querySelectorAll<HTMLElement>("[data-nt-row]:not(:disabled)"),
  );
  if (rows.length === 0) return;
  e.preventDefault();
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next =
    e.key === "ArrowDown"
      ? rows[(at + 1) % rows.length]
      : rows[(at - 1 + rows.length) % rows.length];
  next.focus();
}
