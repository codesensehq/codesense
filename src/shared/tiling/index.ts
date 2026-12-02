// SPDX-License-Identifier: MIT
// ---------------------------------------------------------------------------
// The tiling kit: one tree, one renderer and one drag-zone rule for every tile kind. A leaf is an
// opaque id (a terminal, any team's agent, any markdown or HTML doc), so nothing here knows what
// fills a tile, which team it belongs to or which window shows it. The kit imports nothing from
// features or stores; `tiling-kit.guard.test.ts` holds it to that.
// ---------------------------------------------------------------------------

export {
  LAYOUT_UNDO_LIMIT,
  nextLayoutRedo,
  nextLayoutUndo,
  recordLayoutChange,
  redoLayoutChange,
  undoLayoutChange,
  type LayoutActor,
  type LayoutSnapshot,
  type LayoutStep,
} from "./layout-undo";
export {
  LANDMARK_ORDER,
  focusLandmark,
  registerLandmark,
  useLandmark,
  type LandmarkStop,
} from "./landmarks";
export * from "./mosaic-tree";
export { MosaicView, type MosaicRenderProbe, type MosaicViewProps } from "./mosaic-view";
export { ROOT_SPLIT_KEY, stabilizeTree, type StableNode, type StableTree } from "./stabilize-tree";
export { TileGroup, reconcileSizes, type TileLike, type TileRenderContext } from "./tile-group";
export * from "./zones";
export * from "./size-class";
export {
  TabBarFitContext,
  TileSizeClassContext,
  TileSizeProvider,
  useTabBarFit,
  useTileSizeClass,
} from "./use-tile-size-class";
export {
  NO_ARRANGEMENT,
  arrangementPathKey,
  solvePane,
  solveWidths,
  type PaneDrawn,
  type TileArrangement,
  type TileSpace,
} from "./width-solver";
export {
  dragZoneTiles,
  dropAt,
  type DragZoneTilesOptions,
  type TileDragSource,
  type TileDrop,
  type TileDropZone,
} from "./tile-drops";
export {
  closeKey,
  closeTile,
  leafRects,
  moveTabToward,
  pickTab,
  placeKey,
  reopenClosed,
  shiftTab,
  stepTab,
  tileNeighbour,
  type ClosedEntry,
  type TabMove,
  type TileClose,
  type TileDirection,
  type TileLayout,
  type TileRename,
  type TileReopen,
  type TileSideWord,
  type UnitRect,
} from "./tile-keys";
