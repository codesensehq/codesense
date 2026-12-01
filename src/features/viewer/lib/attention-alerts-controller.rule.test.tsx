// SPDX-License-Identifier: MIT
import { projectSessionStatus } from "@/test/session-projection-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Toaster } from "sonner";

import { resetDotSinceForTests } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import {
  resetManagedSessionStoreForTests,
  useManagedSessionStore,
} from "@/shared/stores/use-managed-session-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";

/**
 * The one rule for OS notifications: a notification fires only for needs-you mail
 * to the person, an Ask from any session, or a permission prompt in a session the
 * person opened. Real stores → the controller → a faked notification plugin.
 */

const os = vi.hoisted(() => ({
  sendNotification: vi.fn(),
  focusCb: null as null | ((e: { payload: boolean }) => void),
}));

vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: () => Promise.resolve(true),
  requestPermission: () => Promise.resolve("granted"),
  sendNotification: os.sendNotification,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: (cb: (e: { payload: boolean }) => void) => {
      os.focusCb = cb;
      return Promise.resolve(() => {});
    },
    setBadgeCount: () => Promise.resolve(),
    unminimize: () => Promise.resolve(),
    show: () => Promise.resolve(),
    setFocus: () => Promise.resolve(),
  }),
}));

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  killPty: vi.fn().mockResolvedValue(undefined),
}));

const { startAttentionAlerts, reportNeedsYouMail, setNeedsYouMailUnread, BURST_MS, COOLDOWN_MS } =
  await import("./attention-alerts-controller");
const { resetOsAttentionForTests } = await import("./os-attention");
const { useAgentListProjectionStore } = await import("@/features/viewer/lib/agent-list-projection");

installTerminalLayoutHarness();

const TEAM = "acme:default";
const ws = (id: string): Workspace => ({
  id,
  kind: "story",
  cwd: `/${id}`,
  status: "ready",
  storyId: id.toUpperCase(),
});

/** A roster row for a session, by default one the person opened from the app. */
const row = (sessionId: string, extra: Partial<AgentSessionRow> = {}): AgentSessionRow => ({
  id: sessionId,
  handle: sessionId,
  sessionId,
  kind: "agent",
  alive: true,
  backgrounded: false,
  startedWith: null,
  startedAtMs: null,
  launcher: "codesense",
  lastOutputMs: null,
  ...extra,
});
const setRoster = (...rows: AgentSessionRow[]) =>
  useAgentListProjectionStore.setState({ sessions: rows });

type Wire = Parameters<ReturnType<typeof useViewerStore.getState>["setSessionAiStatus"]>[1];
const setStatus = (sid: string, status: Wire) =>
  useViewerStore.getState().setSessionAiStatus(sid, status);
const hook = (sid: string, event: "UserPromptSubmit" | "Stop" | "StopFailure") =>
  useAgentStateStore.getState().recordSignal(sid, {
    tier: 1,
    signal: { kind: "claude-hook", event },
  });
const settle = () => vi.advanceTimersByTimeAsync(0);
const setFocused = (f: boolean) => os.focusCb?.({ payload: f });
const titles = () => os.sendNotification.mock.calls.map((c) => (c[0] as { title: string }).title);

let stop: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  os.sendNotification.mockReset();
  os.focusCb = null;
  resetOsAttentionForTests();
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    softClosedWorkspaces: { [TEAM]: {} },
    aiStatusBySession: {},
    progressBySession: {},
    terminalVisible: true,
    foregroundLayout: {},
    settings: {
      ...useViewerStore.getState().settings,
      osNotifications: undefined,
      needsYouMailNotifications: undefined,
      notificationSound: undefined,
    },
  });
  seedTerminalTabs(TEAM, "w1", [{ session: "sid-a", name: "Tab a" }], { active: "sid-a" });
  seedTerminalTabs(TEAM, "w2", [{ session: "sid-c", name: "Tab c" }], { active: "sid-c" });
  useAgentStateStore.setState({ bySession: {}, exitBySession: {}, stateSince: {}, seenAt: {} });
  resetDotSinceForTests();
  resetManagedSessionStoreForTests();
  useAgentListProjectionStore.setState({ sessions: null });
});

afterEach(() => {
  stop();
  vi.useRealTimers();
  cleanup();
  document.body.innerHTML = "";
});

/** Start with the window in the background. */
async function startAway() {
  stop = startAttentionAlerts();
  await settle();
  setFocused(false);
}

describe("an agent finishing a turn or going idle interrupts no one", () => {
  async function longTurn(sid: string) {
    hook(sid, "UserPromptSubmit");
    await settle();
    await vi.advanceTimersByTimeAsync(45_000);
    hook(sid, "Stop");
    await settle();
  }
  const noAlert = async () => {
    await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
    expect(document.querySelector("[data-sonner-toast]")).toBeNull();
    expect(document.body.textContent).not.toMatch(/finished|Jump/);
    expect(os.sendNotification).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    render(<Toaster />);
    setRoster(row("sid-a"), row("sid-c"));
  });

  it("a long turn that ends while the window is focused, on another tab: no toast, no pill", async () => {
    stop = startAttentionAlerts();
    await settle();
    await longTurn("sid-c");
    await noAlert();
  });

  it("a long turn that ends while the window is in the background: no notification", async () => {
    await startAway();
    await longTurn("sid-c");
    await noAlert();
  });

  it.each([false, true])("a busy agent going idle (focused=%s): nothing", async (focused) => {
    stop = startAttentionAlerts();
    await settle();
    if (!focused) setFocused(false);
    setStatus("sid-c", "running");
    await settle();
    await vi.advanceTimersByTimeAsync(45_000);
    setStatus("sid-c", undefined); // the wire's idle clears the stored status
    await settle();
    await noAlert();
  });
});

describe("OS notifications follow the one rule", () => {
  describe("allowed: one notification each", () => {
    it.each<[string, AgentSessionRow]>([
      ["a nav-opened tab", row("sid-c", { launcher: "codesense" })],
      ["a dashboard-launched tab", row("sid-c", { launcher: "dashboards/home.html" })],
      ["a hand-started extra tab (placeholder row)", row("sid-c", { launcher: null })],
    ])("a permission prompt in %s", async (_label, r) => {
      setRoster(r);
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(titles()).toEqual(["W2 · Tab c needs your permission"]);
    });

    it("an Ask, even from an agent-launched seat", async () => {
      setRoster(row("sid-c", { launchedBy: "lead-1" }));
      await startAway();
      useManagedSessionStore
        .getState()
        .addPendingAsk({ correlationId: "ask-user-1", sessionId: "sid-c", question: "Ship?" });
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(titles()).toEqual(["W2 · Tab c has a question for you"]);
    });

    it("needs-you mail to the person, with the switch on by default", async () => {
      setRoster();
      await startAway();
      setNeedsYouMailUnread(["7"]);
      reportNeedsYouMail(
        [{ id: "7", from: "Lead", summary: "Pick a plan", open: () => {} }],
        () => {},
      );
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(os.sendNotification.mock.calls.map((c) => c[0])).toEqual([
        { title: "Lead", body: "Pick a plan" },
      ]);
    });
  });

  describe("denied: no notification", () => {
    it.each<[string, AgentSessionRow]>([
      ["an agent-launched seat", row("sid-c", { launchedBy: "lead-1" })],
      [
        "a reactor-dispatched seat",
        row("sid-c", { provenance: { runId: "r1", storyId: "DEMO-63" } }),
      ],
      ["a backgrounded session", row("sid-c", { backgrounded: true })],
    ])("a permission prompt in %s", async (_label, r) => {
      setRoster(r);
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
    });

    it.each<[string, () => void]>([
      [
        "a crash",
        () => {
          hook("sid-c", "UserPromptSubmit");
          useAgentStateStore
            .getState()
            .recordPtyExit("sid-c", { code: 139, signal: null, requested: false });
        },
      ],
      ["an error", () => setStatus("sid-c", "error")],
      ["an API error", () => hook("sid-c", "StopFailure")],
      [
        "a self-reported block",
        () => {
          useViewerStore.getState().setSessionProgress("sid-c", { phase: "blocked", note: "x" });
          useAgentStateStore.getState().recordSignal("sid-c", {
            tier: 1,
            signal: { kind: "signal-progress", phase: "blocked" },
          });
        },
      ],
      [
        "a needs-attention outcome",
        () => {
          useManagedSessionStore.getState().applyDoneStatus("sid-c", "needs-attention");
          projectSessionStatus("sid-c", "dropped");
        },
      ],
      [
        "a startup screen",
        () => projectSessionStatus("sid-c", "running", { needsYouKind: "startup" }),
      ],
    ])("%s from a session the person opened", async (_label, act) => {
      setRoster(row("sid-c"));
      await startAway();
      act();
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
    });

    it("needs-you mail with the mail switch off", async () => {
      useViewerStore.getState().updateSettings({ needsYouMailNotifications: false });
      setRoster();
      await startAway();
      setNeedsYouMailUnread(["7"]);
      reportNeedsYouMail([{ id: "7", from: "Lead", summary: "Pick", open: () => {} }], () => {});
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
    });

    it("a permission prompt while the roster has not loaded", async () => {
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
    });

    it("anything with the master switch off", async () => {
      useViewerStore.getState().updateSettings({ osNotifications: false });
      setRoster(row("sid-c"));
      await startAway();
      setStatus("sid-c", "needs-permission");
      setNeedsYouMailUnread(["7"]);
      reportNeedsYouMail([{ id: "7", from: "Lead", summary: "Pick", open: () => {} }], () => {});
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
    });
  });

  describe("a permission prompt whose roster row has not landed is held", () => {
    it.each<[string, AgentSessionRow, string[]]>([
      [
        "a person-opened row lands: it notifies once",
        row("sid-c"),
        ["W2 · Tab c needs your permission"],
      ],
      ["an agent-launched row lands: nothing", row("sid-c", { launchedBy: "lead-1" }), []],
    ])("%s", async (_label, landed, expected) => {
      setRoster(row("sid-a"));
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
      setRoster(row("sid-a"), landed);
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      useViewerStore.setState({
        aiStatusBySession: { ...useViewerStore.getState().aiStatusBySession },
      });
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(titles()).toEqual(expected);
    });
  });

  it("a denied item never consumes the cooldown", async () => {
    setRoster(row("sid-a", { launchedBy: "lead-1" }), row("sid-c"));
    await startAway();
    setStatus("sid-a", "needs-permission");
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(os.sendNotification).not.toHaveBeenCalled();
    setStatus("sid-c", "needs-permission");
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(titles()).toEqual(["W2 · Tab c needs your permission"]);
  });
});
