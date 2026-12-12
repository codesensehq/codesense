// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const goTo = vi.hoisted(() => vi.fn((..._args: unknown[]) => "went" as const));
vi.mock("./presence-go-to", async (actual) => ({
  ...(await actual<typeof import("./presence-go-to")>()),
  goToRosterEntry: goTo,
}));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  presenceControlSet: vi.fn(() => new Promise(() => {})),
}));

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/tauri/commands";

import { openCursorChat, resetCursorChatsForTests, useOpenCursorChat } from "./cursor-chat-open";
import { letUse, presenceControlOf, resetPresenceControlsForTests } from "./presence-control";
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
