// SPDX-License-Identifier: MIT
/**
 * The person's unread posts in a workspace's chat room: the same count on every surface that
 * shows the room, read for every room at once (`workspace_chat_human_rooms`) and shared by every
 * reader. A post landing or a room being read anywhere re-reads it, so opening the room clears
 * its count wherever it is shown. Agents' own unread posts (`groupUnread`) are not this count.
 */
import { useEffect } from "react";
import { create } from "zustand";

import { logger } from "@/shared/lib/logger";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { workspaceChatHumanRooms } from "@/tauri/commands";

const UPDATED_EVENT = "codesense:workspace-chat-updated";
const VIEWED_EVENT = "codesense:workspace-chat-viewed";

const useRoomUnreadStore = create<{ byWorkspace: Readonly<Record<string, number>> }>(() => ({
  byWorkspace: {},
}));

let readers = 0;
let stopListening: (() => void) | null = null;
let reading = false;
let readAgain = false;

async function readRooms(): Promise<void> {
  // A change while a read is in flight reads once more after it, never in parallel.
  if (reading) {
    readAgain = true;
    return;
  }
  reading = true;
  try {
    const rooms = await workspaceChatHumanRooms();
    if (readers > 0)
      useRoomUnreadStore.setState({
        byWorkspace: Object.fromEntries(rooms.map((r) => [r.workspaceId, r.unread])),
      });
  } catch (error) {
    // The last counts stay: a failed read is not a read room.
    logger.warn("room-unread", `reading chat rooms failed: ${String(error)}`);
  } finally {
    reading = false;
    if (readAgain && readers > 0) {
      readAgain = false;
      void readRooms();
    }
  }
}

function addReader() {
  readers += 1;
  if (readers > 1) return;
  void readRooms();
  const offs = [
    listenScoped(UPDATED_EVENT, "every-window", () => void readRooms()),
    listenScoped(VIEWED_EVENT, "every-window", () => void readRooms()),
  ];
  // A listen that fails (no app events, as in a test) leaves the counts as last read.
  for (const off of offs) off.catch(() => {});
  stopListening = () => offs.forEach((off) => void off.then((u) => u()).catch(() => {}));
}

function removeReader() {
  readers -= 1;
  if (readers > 0) return;
  stopListening?.();
  stopListening = null;
}

/** Tests: forget every count and reader. */
export function resetRoomUnreadForYou() {
  stopListening?.();
  stopListening = null;
  readers = 0;
  readAgain = false;
  useRoomUnreadStore.setState({ byWorkspace: {} });
}

/** The person's unread posts in `workspaceId`'s room (0 for none, unknown or no room). */
export function useRoomUnreadForYou(workspaceId: string | null): number {
  useEffect(() => {
    if (!workspaceId) return;
    addReader();
    return removeReader;
  }, [workspaceId]);
  return useRoomUnreadStore((s) => (workspaceId ? (s.byWorkspace[workspaceId] ?? 0) : 0));
}
