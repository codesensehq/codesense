// SPDX-License-Identifier: MIT
/**
 * `main`'s side of a move: the hand-off of a tab, a tile body or a workspace or group file it
 * lets go (`hand-off.ts`; a group that opens in a new window leaves `main`'s view), the abort that
 * takes it back, the items that come back to it (`items-returned.ts`), and the opens a
 * satellite sends it (`open-in-main.ts`). Each event is sent to `main` alone, so the
 * listeners sit on `main`'s own webview.
 */
import { useEffect } from "react";
import { leaveShownGroup } from "@/features/viewer/lib/group-menu";
import { windowHandOffAck } from "@/tauri/commands";
import { currentWebviewWindow, isMainWindow } from "@/shared/lib/current-window";
import { createListenerGroup } from "@/shared/lib/tauri-listeners";
import { createHandOff, mainTabSide } from "./hand-off";
import { layoutHandOff } from "./hand-off-layout";
import { tileHandOffSide } from "./hand-off-tile";
import { receiveItemsReturned } from "./items-returned";
import { listenForOpenInMain } from "./open-in-main";
import {
  HAND_OFF_EVENT,
  ITEMS_RETURNED_EVENT,
  MOVE_ABORTED_EVENT,
  type HandOffRequest,
  type ItemsReturned,
  type MoveAborted,
} from "./window-slice";

export function useMainWindowMoves() {
  useEffect(() => {
    if (!isMainWindow()) return;
    const handOff = createHandOff(
      mainTabSide(),
      windowHandOffAck,
      tileHandOffSide(),
      layoutHandOff(leaveShownGroup),
    );
    // A group: a listen that fails to register (no Tauri runtime) is caught when it fails,
    // not at unmount, and one still pending at unmount unlistens when it lands.
    const listeners = createListenerGroup();
    listeners.track(
      currentWebviewWindow().listen<HandOffRequest>(HAND_OFF_EVENT, (event) => {
        void handOff.onHandOff(event.payload);
      }),
    );
    listeners.track(
      currentWebviewWindow().listen<MoveAborted>(MOVE_ABORTED_EVENT, (event) =>
        handOff.onAborted(event.payload),
      ),
    );
    listeners.track(
      currentWebviewWindow().listen<ItemsReturned>(ITEMS_RETURNED_EVENT, (event) => {
        void receiveItemsReturned(event.payload);
      }),
    );
    listeners.track(listenForOpenInMain());
    return () => listeners.dispose();
  }, []);
}
