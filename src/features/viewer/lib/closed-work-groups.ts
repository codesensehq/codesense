// SPDX-License-Identifier: MIT
/**
 * The work groups the person closed from a group's menu ("Close group"), kept on this Mac so a
 * closed group stays out of the nav's By work list. A group is its lead's role and its work, so
 * the same lead starting other work shows again. Its agents' tabs and chats are untouched.
 */
import { create } from "zustand";

import type { AgentSessionRow } from "@/tauri/commands";

const STORAGE_KEY = "codesense.closed-work-groups";
/** The most closed groups kept: the oldest goes first. */
const MAX_KEPT = 200;

/** A group's key: its team, its lead's role (the claimed role, else the tab's handle) and its
 *  work. */
export function closedWorkKey(
  teamKey: string,
  lead: Pick<AgentSessionRow, "queueRole" | "handle">,
  work: string | null,
): string {
  return `${teamKey}|${lead.queueRole?.trim() || lead.handle}|${work ?? ""}`;
}

function readKept(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export const useClosedWorkGroups = create<{
  closed: ReadonlySet<string>;
  close: (key: string) => void;
}>((set, get) => ({
  closed: new Set(readKept()),
  close: (key) => {
    const kept = [...get().closed].filter((k) => k !== key);
    kept.push(key);
    const next = kept.slice(-MAX_KEPT);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Kept for this window only when storage is unavailable.
    }
    set({ closed: new Set(next) });
  },
}));
