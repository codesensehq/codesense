// SPDX-License-Identifier: MIT
/**
 * The pinned edge's fake backend: the window's pins, each write the edge makes, and the Inbox
 * count on the 14:02 sample day, from the mock backend's handler. It imports no app module at
 * load, so a `vi.mock` factory can load it while the modules it stands in for are still loading.
 */
import { vi } from "vitest";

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

let mock: Promise<(cmd: string, args: unknown) => Promise<unknown>> | null = null;

/** What waits on the person in `team` on the 14:02 day, as the mock backend answers it. */
async function waitingOn(team: { org: string; team: string }) {
  mock ??= Promise.all([import("@/app/mock/mock-backend"), import("@/app/mock/scenario")]).then(
    ([{ createMockBackend }, { resolveScenario }]) =>
      createMockBackend(resolveScenario(""), "") as unknown as (
        cmd: string,
        args: unknown,
      ) => Promise<unknown>,
  );
  return (await (
    await mock
  )("agent_read_needs_you_count", { team })) as { count: number };
}

export const commandsMock = {
  windowPinsRead: vi.fn(async () => backend.pins ?? []),
  windowPinsWrite: vi.fn(async (keys: string[]) => {
    if (backend.refuse) return { refused: backend.refuse };
    backend.writes.push(keys);
    backend.pins = keys;
    return { ok: true as const };
  }),
  agentReadNeedsYouCount: vi.fn((team: { org: string; team: string }) => waitingOn(team)),
};
