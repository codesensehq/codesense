// SPDX-License-Identifier: MIT
/**
 * The agent chat overlay's layout for a pane size: the design's breakpoint table as one
 * function, so the overlay reads its pane's width and height and every size gets its own
 * layout from the same markup.
 */
import { TILE_SHORT_BELOW_PX, TILE_XS_BELOW_PX } from "@/shared/tiling/size-class";

export type OverlayWidth = "XS" | "S" | "M" | "L";
export type OverlayHeight = "short" | "medium" | "tall";
/** How the pins are drawn: side-by-side tiles, rows, a column beside the chat, or chips. */
/** The sender avatar's size: small when narrow or short, the default at M, larger at L. */
export type OverlayAvatarSize = "sm" | "md" | "lg";
export type OverlayPinShape = "tiles" | "rows" | "rail" | "line";
export type OverlayRecordField = "model" | "cost" | "files" | "time" | "story";

export interface OverlayLayout {
  width: OverlayWidth;
  height: OverlayHeight;
  head: "one-line" | "two-line";
  /** The agent's kind shows in the head from 400 × 600. */
  showKind: boolean;
  /** Under 400 wide in a one-line head, the status word leads the record line. */
  statusInRecord: boolean;
  record: "own-line" | "in-head";
  recordFields: OverlayRecordField[];
  pins: OverlayPinShape;
  /** Button labels fold into icons under 480 wide. */
  iconButtons: boolean;
  avatars: OverlayAvatarSize;
  textPx: 12 | 13;
}

export function overlayLayout(w: number, h: number): OverlayLayout {
  const width: OverlayWidth = w < TILE_XS_BELOW_PX ? "XS" : w < 480 ? "S" : w < 820 ? "M" : "L";
  const height: OverlayHeight = h < TILE_SHORT_BELOW_PX ? "short" : h < 600 ? "medium" : "tall";
  const short = height === "short";
  const oneLine = short || (w < 480 && h < 600);
  const pins: OverlayPinShape =
    w >= 480 && h >= TILE_SHORT_BELOW_PX
      ? "tiles"
      : w < 480 && h >= 600
        ? "rows"
        : short && w >= 640
          ? "rail"
          : "line";
  const recordFields = (["model", "cost", "files", "time", "story"] as const).filter(
    (f) => !(f === "time" && w < 480) && !(f === "files" && w < 400) && !(f === "model" && w < 300),
  );
  return {
    width,
    height,
    head: oneLine ? "one-line" : "two-line",
    showKind: w >= 400 && h >= 600,
    statusInRecord: oneLine && w < 400,
    record: short && w >= 640 ? "in-head" : "own-line",
    recordFields,
    pins,
    iconButtons: w < 480,
    avatars: short || width === "XS" || width === "S" ? "sm" : width === "M" ? "md" : "lg",
    textPx: w >= 400 && h >= 480 ? 13 : 12,
  };
}
