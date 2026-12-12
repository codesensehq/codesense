// SPDX-License-Identifier: MIT
import { useId, type ReactNode } from "react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * A dropdown menu item that can't act right now and says why. With a `reason` it stays in the
 * menu's arrow-key order (never Radix `disabled`, which skips it and hides the why), its label is
 * dimmed and its reason shows under it at full ink, selecting it does nothing and the menu stays
 * open. It is named by its label and described by its reason. With no reason it is a plain item
 * that runs `onSelect`.
 *
 * A pointer-hovered dimmed item stays unlit on purpose, like a disabled native menu item; keyboard
 * focus lights it so its reason is read.
 */
export function DimmedMenuItem({
  reason,
  onSelect,
  className,
  children,
  ...rest
}: {
  reason: string | null;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
  "data-testid"?: string;
}) {
  const labelId = useId();
  const reasonId = useId();
  if (!reason)
    return (
      <DropdownMenuItem className={className} onSelect={onSelect} {...rest}>
        {children}
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem
      {...rest}
      className={cn(
        className,
        // A pointer's focus (Radix focuses the item under it) doesn't light it; a key's does.
        "group flex-col items-start gap-0.5 focus:bg-transparent focus:text-current focus-visible:bg-accent focus-visible:text-accent-foreground",
      )}
      aria-disabled="true"
      aria-labelledby={labelId}
      aria-describedby={reasonId}
      // Inert: the menu stays open on the item, so its reason can still be read.
      onSelect={(e) => e.preventDefault()}
    >
      {/* The label's text dims; a shortcut hint in it keeps its own ink, and so its contrast. */}
      <span
        id={labelId}
        className="flex w-full items-center gap-1.5 text-foreground/50 group-focus-visible:text-accent-foreground/50"
      >
        {children}
      </span>
      {/* On keyboard focus the item takes the accent background; the reason follows its ink. */}
      <span
        id={reasonId}
        className="block max-w-64 text-xs text-muted-foreground group-focus-visible:text-accent-foreground"
      >
        {reason}
      </span>
    </DropdownMenuItem>
  );
}
