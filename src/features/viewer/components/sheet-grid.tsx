// SPDX-License-Identifier: MIT
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";

import { cellAddress, columnLabel } from "../lib/sheet-address";
import {
  cellKey,
  columnAt,
  HEADER_HEIGHT,
  mergeHead,
  ROW_HEIGHT,
  type SheetLayout,
} from "../lib/sheet-layout";

export interface GridPoint {
  r: number;
  c: number;
}

const OVERSCAN = 2;
const HEADER_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in srgb, var(--cs-grid) 35%, var(--cs-page))",
  color: "color-mix(in srgb, var(--cs-page-fg) 65%, var(--cs-page))",
};
const SELECTED_HEADER_STYLE: CSSProperties = {
  backgroundColor: "color-mix(in srgb, var(--primary) 22%, var(--cs-page))",
  color: "var(--cs-page-fg)",
  fontWeight: 600,
};

/**
 * One sheet as a grid: row numbers, column letters, the cells of the part in view, and a selected
 * cell outlined in the accent. Only what is on screen is drawn, so a 5,000 × 200 sheet costs a few
 * hundred elements. Frozen rows and columns, and the headers, stay in view as it scrolls: each
 * sits in a zero-size layer that sticks to the top, the left, or both (the corner), and everything
 * in a layer is placed with the same arithmetic as the cells that scroll.
 */
export function SheetGrid({
  layout,
  selection,
  onSelect,
  onOpenLink,
  focusTarget,
}: {
  layout: SheetLayout;
  selection: GridPoint | null;
  onSelect: (point: GridPoint) => void;
  onOpenLink: (url: string) => void;
  /** A cell to bring into view (an agent's open, or a key's move); `id` changes for each ask. */
  focusTarget?: (GridPoint & { id: number }) | null;
}) {
  const { sheet, lefts, rowHeaderWidth: RHW } = layout;
  const root = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const fr = sheet.frozenRows;
  const fc = sheet.frozenCols;
  const frozenW = lefts[fc] ?? 0;
  const frozenH = fr * ROW_HEIGHT;
  const totalW = RHW + (lefts[sheet.shownCols] ?? 0);
  const totalH = HEADER_HEIGHT + sheet.shownRows * ROW_HEIGHT;

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const ensureVisible = useCallback(
    (r: number, c: number) => {
      const el = root.current;
      if (!el) return;
      const w = el.clientWidth;
      const h = el.clientHeight;
      const head = mergeHead(layout, r, c);
      const x1 = RHW + (lefts[head.c] ?? 0);
      const x2 = RHW + (lefts[head.c + 1] ?? 0);
      const y1 = HEADER_HEIGHT + head.r * ROW_HEIGHT;
      const y2 = y1 + ROW_HEIGHT;
      let left = el.scrollLeft;
      let top = el.scrollTop;
      if (head.c >= fc) {
        if (x1 < left + RHW + frozenW) left = x1 - RHW - frozenW;
        else if (x2 > left + w) left = x2 - w;
      }
      if (head.r >= fr) {
        if (y1 < top + HEADER_HEIGHT + frozenH) top = y1 - HEADER_HEIGHT - frozenH;
        else if (y2 > top + h) top = y2 - h;
      }
      if (left !== el.scrollLeft || top !== el.scrollTop)
        el.scrollTo({ left: Math.max(0, left), top: Math.max(0, top) });
    },
    [layout, lefts, RHW, fc, fr, frozenW, frozenH],
  );

  const focusId = focusTarget?.id;
  useEffect(() => {
    if (focusTarget) ensureVisible(focusTarget.r, focusTarget.c);
    // Each ask for a cell (its id) scrolls once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId]);

  const move = (r: number, c: number) => {
    const next = {
      r: Math.min(Math.max(0, r), sheet.shownRows - 1),
      c: Math.min(Math.max(0, c), sheet.shownCols - 1),
    };
    const head = mergeHead(layout, next.r, next.c);
    onSelect(head);
    ensureVisible(head.r, head.c);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || sheet.shownRows === 0 || sheet.shownCols === 0) return;
    const at = selection ?? { r: 0, c: 0 };
    const page = Math.max(1, Math.floor((size.h - HEADER_HEIGHT - frozenH) / ROW_HEIGHT) - 1);
    // A merged cell moves on past its own span.
    const merge = layout.mergeAt.get(cellKey(at.r, at.c));
    const down = (merge?.r2 ?? at.r) + 1;
    const right = (merge?.c2 ?? at.c) + 1;
    let target: GridPoint | null = null;
    switch (event.key) {
      case "ArrowDown":
        target = { r: down, c: at.c };
        break;
      case "ArrowUp":
        target = { r: at.r - 1, c: at.c };
        break;
      case "ArrowRight":
      case "Tab":
        target =
          event.key === "Tab" && event.shiftKey ? { r: at.r, c: at.c - 1 } : { r: at.r, c: right };
        break;
      case "ArrowLeft":
        target = { r: at.r, c: at.c - 1 };
        break;
      case "PageDown":
        target = { r: at.r + page, c: at.c };
        break;
      case "PageUp":
        target = { r: at.r - page, c: at.c };
        break;
      case "Home":
        target = hasMod(event) ? { r: 0, c: 0 } : { r: at.r, c: 0 };
        break;
      case "End":
        target = { r: at.r, c: sheet.shownCols - 1 };
        break;
      case "Enter": {
        const link = selection
          ? layout.cells.get(cellKey(selection.r, selection.c))?.link
          : undefined;
        if (link) {
          event.preventDefault();
          onOpenLink(link);
        }
        return;
      }
      default:
        return;
    }
    event.preventDefault();
    move(target.r, target.c);
  };

  const onClick = (event: MouseEvent) => {
    const el = (event.target as Element).closest<HTMLElement>("[data-r]");
    if (!el) return;
    const point = { r: Number(el.dataset.r), c: Number(el.dataset.c) };
    onSelect(point);
    root.current?.focus({ preventScroll: true });
    // A link follows a modified click, as in a spreadsheet; a plain click only selects.
    const link = layout.cells.get(cellKey(point.r, point.c))?.link;
    if (link && hasMod(event)) onOpenLink(link);
  };

  const rowsFrom = Math.max(fr, Math.floor((scroll.top + frozenH) / ROW_HEIGHT) - OVERSCAN);
  const rowsTo = Math.min(
    sheet.shownRows,
    Math.ceil((scroll.top + Math.max(size.h, 1) - HEADER_HEIGHT) / ROW_HEIGHT) + OVERSCAN,
  );
  const colsFrom = Math.max(fc, columnAt(lefts, scroll.left + frozenW) - OVERSCAN);
  const colsTo = Math.min(
    sheet.shownCols,
    columnAt(lefts, scroll.left + Math.max(size.w, 1) - RHW) + 1 + OVERSCAN,
  );

  const layers = useMemo(() => {
    const body: ReactNode[] = [];
    const left: ReactNode[] = [];
    const top: ReactNode[] = [];
    const corner: ReactNode[] = [];
    const cellNode = (r: number, c: number) => {
      const key = cellKey(r, c);
      if (layout.covered.has(key)) return null;
      const merge = layout.mergeAt.get(key);
      const cell = layout.cells.get(key);
      const c2 = merge?.c2 ?? c;
      const r2 = merge?.r2 ?? r;
      const selected = selection?.r === r && selection.c === c;
      return (
        <div
          key={key}
          role="gridcell"
          aria-selected={selected}
          data-r={r}
          data-c={c}
          data-address={cellAddress(r, c)}
          data-selected={selected ? "" : undefined}
          className={cn(
            "absolute box-border overflow-hidden border-r border-b px-1.5 text-xs leading-[19px] text-ellipsis whitespace-nowrap",
            cell?.num && "text-right",
            cell?.link && "cursor-pointer text-primary underline",
            cell?.error && "text-destructive",
          )}
          style={{
            left: RHW + (lefts[c] ?? 0),
            top: HEADER_HEIGHT + r * ROW_HEIGHT,
            width: (lefts[c2 + 1] ?? 0) - (lefts[c] ?? 0),
            height: (r2 - r + 1) * ROW_HEIGHT,
            borderColor: "var(--cs-grid)",
            backgroundColor: "var(--cs-page)",
            color: cell?.link || cell?.error ? undefined : "var(--cs-page-fg)",
            boxShadow: selected ? "inset 0 0 0 2px var(--primary)" : undefined,
          }}
        >
          {cell?.text}
        </div>
      );
    };
    const header = (
      key: string,
      x: number,
      y: number,
      w: number,
      h: number,
      text: string,
      hot: boolean,
    ) => (
      <div
        key={key}
        aria-hidden
        className="absolute box-border flex items-center justify-center border-r border-b text-xs whitespace-nowrap"
        style={{
          left: x,
          top: y,
          width: w,
          height: h,
          borderColor: "var(--cs-grid)",
          ...(hot ? SELECTED_HEADER_STYLE : HEADER_STYLE),
        }}
      >
        {text}
      </div>
    );
    corner.push(header("corner", 0, 0, RHW, HEADER_HEIGHT, "", false));
    const letter = (c: number) =>
      header(
        `col${c}`,
        RHW + (lefts[c] ?? 0),
        0,
        (lefts[c + 1] ?? 0) - (lefts[c] ?? 0),
        HEADER_HEIGHT,
        columnLabel(c),
        selection?.c === c,
      );
    const number = (r: number) =>
      header(
        `row${r}`,
        0,
        HEADER_HEIGHT + r * ROW_HEIGHT,
        RHW,
        ROW_HEIGHT,
        String(r + 1),
        selection?.r === r,
      );
    for (let c = 0; c < fc; c += 1) corner.push(letter(c));
    for (let c = colsFrom; c < colsTo; c += 1) top.push(letter(c));
    for (let r = 0; r < fr; r += 1) corner.push(number(r));
    for (let r = rowsFrom; r < rowsTo; r += 1) left.push(number(r));
    for (let r = 0; r < fr; r += 1) {
      for (let c = 0; c < fc; c += 1) corner.push(cellNode(r, c));
      for (let c = colsFrom; c < colsTo; c += 1) top.push(cellNode(r, c));
    }
    for (let r = rowsFrom; r < rowsTo; r += 1) {
      for (let c = 0; c < fc; c += 1) left.push(cellNode(r, c));
      for (let c = colsFrom; c < colsTo; c += 1) body.push(cellNode(r, c));
    }
    return { body, left, top, corner };
  }, [layout, selection, RHW, lefts, fr, fc, rowsFrom, rowsTo, colsFrom, colsTo]);

  const sticky = (z: number, edges: CSSProperties): CSSProperties => ({
    position: "sticky",
    width: 0,
    height: 0,
    zIndex: z,
    ...edges,
  });

  return (
    <div
      ref={root}
      role="grid"
      aria-label={sheet.name}
      aria-rowcount={sheet.shownRows}
      aria-colcount={sheet.shownCols}
      tabIndex={0}
      data-testid="sheet-grid"
      data-sheet={sheet.name}
      data-frozen-rows={fr}
      data-frozen-cols={fc}
      className="relative h-full min-h-0 w-full overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
      onScroll={(event) =>
        setScroll({ left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop })
      }
      onKeyDown={onKeyDown}
      onClick={onClick}
    >
      <div className="relative" style={{ width: totalW, height: totalH }}>
        <div style={sticky(1, { left: 0 })}>{layers.left}</div>
        <div style={sticky(2, { top: 0 })}>{layers.top}</div>
        <div style={sticky(3, { top: 0, left: 0 })}>{layers.corner}</div>
        {layers.body}
      </div>
    </div>
  );
}
