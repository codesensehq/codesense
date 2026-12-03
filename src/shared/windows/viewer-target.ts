// SPDX-License-Identifier: MIT
/**
 * Where a dashboard's open lands (`src-tauri/src/windows/target.rs`, the `Viewer` row): in a
 * satellite that renders a workspace or group (`shell: true`, whatever it shows), in that
 * window by the default placement; from `main` or a one-item satellite, in `main`. The page's
 * `openFile`, Open as Tab, Edit source and a link into another team read it here, so they
 * cannot differ from the Rust row; both are checked against `fixtures/viewer-target.json`.
 */
import { isMainWindow } from "@/shared/lib/current-window";

import { sliceSource, type SliceView } from "./slice";

/** The window an open from `window` (with its slice) lands in. */
export function viewerTarget(
  window: "main" | "satellite",
  slice: Pick<SliceView, "shell" | "pending"> | null,
): "main" | "caller" {
  if (window === "main") return "main";
  return slice?.shell === true && !slice.pending ? "caller" : "main";
}

/** Whether this window's dashboard opens go to `main` through `openInMain`. */
export function opensInMain(): boolean {
  if (isMainWindow()) return false;
  return viewerTarget("satellite", sliceSource().current()) === "main";
}
