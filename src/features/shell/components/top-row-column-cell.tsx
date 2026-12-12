// SPDX-License-Identifier: MIT
/**
 * A cell of the window's top row over one column below it: it starts at the column's left edge,
 * past the cell before it (which ends at `after`'s right edge), and is as wide as the column,
 * giving way only to the row's trailing controls. The workbench measures both columns as they
 * resize (`useReportColumn`), so the cell follows a divider or a slot as it is dragged.
 *
 * What draws in it is the column's own, portaled in through `ref` (the file area's column tab bar,
 * `TileTabBar` with `column`). Its empty space is the title bar's: it drags the window.
 */
import type { Ref } from "react";

export interface TopRowColumn {
  /** The column's left edge in the window, in CSS px. */
  left: number;
  width: number;
}

export function TopRowColumnCell({
  ref,
  column,
  after,
  testId,
  focused = false,
  fixed = false,
}: {
  ref: Ref<HTMLDivElement>;
  column: TopRowColumn;
  /** The column the previous cell sits over. */
  after: TopRowColumn | null;
  testId: string;
  /** Focus is in the column: the cell is marked by the top row's focus rule. */
  focused?: boolean;
  /** The cell keeps its width: the cells after it give way to the row's trailing controls. */
  fixed?: boolean;
}) {
  // The divider between the two columns: the cell starts past it, over its own column.
  const gap = after ? Math.max(0, column.left - (after.left + after.width)) : 0;
  return (
    <div
      ref={ref}
      data-testid={testId}
      data-top-row-cell=""
      data-column-focused={focused ? "" : undefined}
      className="flex h-10 min-w-0 items-center border-l border-border"
      style={{ flex: `0 ${fixed ? 0 : 1} ${column.width}px`, marginLeft: gap }}
    />
  );
}
