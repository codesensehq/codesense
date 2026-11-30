// SPDX-License-Identifier: MIT
/**
 * The pinned edge's fake backend: the window's pins, each write the edge makes, and the Inbox
 * count on the 14:02 sample day. It imports no app module, so a `vi.mock` factory can load it
 * while the modules it stands in for are still loading.
 */
import { vi } from "vitest";

import { SAMPLE_DAY } from "@/app/mock/sample-day";

export const ORG = "acme";
export const INBOX = `inbox:${ORG}`;
export const NOTES = "notes:scratch";

/** The window's pins as the store keeps them, and each write the edge makes. */
export const backend = {
  pins: null as string[] | null,
  writes: [] as string[][],
  refuse: null as null | "fourth" | "flag-off" | "no-org",
  flag: true,
};

/** Unread mail to the person on the 14:02 day that is not an update (what waits on them), by
 *  team. */
export function waitingOn(team: { org: string; team: string }): { count: number } {
  return {
    count: SAMPLE_DAY.inbox.filter(
      (card) =>
        card.org === team.org &&
        card.team === team.team &&
        card.to === "human" &&
        card.kind !== "update" &&
        !card.read,
    ).length,
  };
}

export const commandsMock = {
  windowPinsRead: vi.fn(async () => backend.pins ?? []),
  windowPinsWrite: vi.fn(async (keys: string[]) => {
    if (backend.refuse) return { refused: backend.refuse };
    backend.writes.push(keys);
    backend.pins = keys;
    return { ok: true as const };
  }),
  agentReadNeedsYouCount: vi.fn(async (team: { org: string; team: string }) => waitingOn(team)),
};
