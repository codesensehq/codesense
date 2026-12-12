// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const goTo = vi.hoisted(() => vi.fn((..._args: unknown[]) => "went" as const));
vi.mock("./presence-go-to", async (actual) => ({
  ...(await actual<typeof import("./presence-go-to")>()),
  goToRosterEntry: goTo,
}));
const engine = vi.hoisted(() => ({
  set: vi.fn((..._args: unknown[]): Promise<unknown> => new Promise(() => {})),
}));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  presenceControlSet: engine.set,
  presencePresentGet: vi.fn(async () => ({ byRole: {} })),
}));

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/tauri/commands";

import { openCursorChat, resetCursorChatsForTests, useOpenCursorChat } from "./cursor-chat-open";
import { letUse, presenceControlOf, resetPresenceControlsForTests } from "./presence-control";
import { usePresenceLanding } from "./presence-go-to";
import {
  closeAgentQuickLook,
  openAgentQuickLook,
  resetQuickLooksForTests,
} from "./presence-quick-look";
import { renderHook } from "@testing-library/react";

const row = (sessionId: string, handle: string) =>
  ({ sessionId, handle, alive: true, displayName: handle }) as unknown as AgentSessionRow;
const ATLAS = { role: "team/atlas", session: "tab-atlas" };
const KIT = { role: "team/kit", session: "tab-kit" };

beforeEach(() => {
  useAgentListProjectionStore.setState({
    sessions: [row("tab-atlas", "team/atlas"), row("tab-kit", "team/kit")],
  });
});
afterEach(() => {
  goTo.mockClear();
  resetQuickLooksForTests();
  resetPresenceControlsForTests();
  resetCursorChatsForTests();
  useAgentListProjectionStore.setState({ sessions: null });
});

it("makes the agent the one present agent and goes to it", () => {
  openAgentQuickLook(ATLAS);
  expect(presenceControlOf(ATLAS).present).toBe(true);
  expect(goTo).toHaveBeenCalledTimes(1);
  expect(goTo.mock.calls[0]![0]).toMatchObject({ currentSession: "tab-atlas", presenceOn: true });
  openAgentQuickLook(KIT);
  expect(presenceControlOf(KIT).present).toBe(true);
  expect(presenceControlOf(ATLAS).present).toBe(false);
});

it("on an agent already present, only goes there: its presence stays on, closed too", () => {
  letUse(ATLAS);
  openAgentQuickLook(ATLAS);
  openAgentQuickLook(ATLAS);
  expect(presenceControlOf(ATLAS).present).toBe(true);
  expect(goTo).toHaveBeenCalledTimes(2);
  closeAgentQuickLook(ATLAS);
  expect(presenceControlOf(ATLAS).present).toBe(true);
});

it("finds the agent by its handle too", () => {
  openAgentQuickLook({ role: "team/kit", session: "team/kit" });
  expect(presenceControlOf(KIT).present).toBe(true);
  expect(goTo.mock.calls[0]![0]).toMatchObject({ currentSession: "tab-kit" });
});

it("an agent the list doesn't know is left as it is, and no one is taken back", () => {
  letUse(KIT);
  openAgentQuickLook({ role: "team/gone", session: "tab-gone" });
  expect(presenceControlOf({ role: "team/gone" }).present).toBe(false);
  expect(presenceControlOf(KIT).present).toBe(true);
  expect(goTo).not.toHaveBeenCalled();
});

it("closing it takes the presence back and closes its chat", () => {
  openAgentQuickLook(ATLAS);
  openCursorChat("tab-atlas", { x: 10, y: 10 }, "cursor");
  closeAgentQuickLook(ATLAS);
  expect(presenceControlOf(ATLAS).present).toBe(false);
  expect(renderHook(() => useOpenCursorChat("tab-atlas")).result.current).toBeNull();
});

it("a grant the engine refuses withdraws the landing and goes to the agent's chat instead", async () => {
  engine.set.mockImplementationOnce(() => Promise.reject(new Error("refused")));
  usePresenceLanding.setState({ session: "tab-atlas", at: Date.now() });
  openAgentQuickLook(ATLAS);
  await vi.waitFor(() => expect(goTo).toHaveBeenCalledTimes(2));
  expect(goTo.mock.calls[1]![0]).toMatchObject({ currentSession: "tab-atlas", presenceOn: false });
  expect(usePresenceLanding.getState().session).toBeNull();
  expect(presenceControlOf(ATLAS).present).toBe(false);
  // Nothing of the quick look's is left to take back on close.
  const sent = engine.set.mock.calls.length;
  closeAgentQuickLook(ATLAS);
  expect(engine.set.mock.calls.length).toBe(sent);
});
