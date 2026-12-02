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
import { osFake as os, resetOsFake, setFocused, titles } from "@/test/attention-os-fake";

/**
 * The one rule for OS notifications: a notification fires only for needs-you mail
 * to the person, an Ask from any session, or a permission prompt in a session the
 * person opened. Real stores → the controller → a faked notification plugin.
 */

vi.mock("@tauri-apps/plugin-notification", async () =>
  (await import("@/test/attention-os-fake")).notificationPluginMock(),
);
vi.mock("@tauri-apps/api/window", async () =>
  (await import("@/test/attention-os-fake")).windowMock(),
);

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  killPty: vi.fn().mockResolvedValue(undefined),
}));

const {
  startAttentionAlerts,
  reportNeedsYouMail,
  setNeedsYouMailUnread,
  BURST_MS,
  COOLDOWN_MS,
  HOLD_MS,
  isPersonOpenedSession,
} = await import("./attention-alerts-controller");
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

let stop: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  resetOsFake();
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

describe("isPersonOpenedSession: whose permission prompt may notify", () => {
  it.each<[string, Partial<AgentSessionRow>, boolean]>([
    ["opened from the app", { launcher: "codesense" }, true],
    ["launched from a dashboard", { launcher: "dashboards/home.html" }, true],
    ["started by hand in a tab", { launcher: null }, true],
    ["launched by an agent", { launchedBy: "lead-1" }, false],
    ["dispatched by a reactor", { provenance: { runId: "r1", storyId: "DEMO-63" } }, false],
    ["running in the background", { backgrounded: true }, false],
  ])("a session %s: %s", (_label, over, expected) => {
    expect(isPersonOpenedSession(row("sid-c", over))).toBe(expected);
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
      expect(titles()).toEqual(expected);
    });

    it("the roster's first load re-checks it: a person-opened row notifies once", async () => {
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
      setRoster(row("sid-c"));
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(titles()).toEqual(["W2 · Tab c needs your permission"]);
    });

    it("a held prompt does not hold back an Ask in the same batch", async () => {
      setRoster(row("sid-a"));
      await startAway();
      setStatus("sid-c", "needs-permission");
      useManagedSessionStore
        .getState()
        .addPendingAsk({ correlationId: "ask-user-1", sessionId: "sid-a", question: "Ship?" });
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(titles()).toEqual(["W1 · Tab a has a question for you"]);
      setRoster(row("sid-a"), row("sid-c"));
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(titles()).toEqual([
        "W1 · Tab a has a question for you",
        "W2 · Tab c needs your permission",
      ]);
    });

    it("a row that lands after the hold has run out: nothing", async () => {
      setRoster(row("sid-a"));
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS);
      await vi.advanceTimersByTimeAsync(HOLD_MS);
      // Any store change flushes again; the held entry has waited too long.
      setRoster(row("sid-a", { displayName: "A" }));
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      setRoster(row("sid-a"), row("sid-c"));
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
    });

    it("notifies with the tab's name as it is when the row lands, not as it was", async () => {
      await startAway();
      setStatus("sid-c", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS);
      useViewerStore.getState().renameTerminalTab(TEAM, "sid-c", "Renamed", "w2");
      await settle();
      setRoster(row("sid-c"));
      await vi.advanceTimersByTimeAsync(BURST_MS + COOLDOWN_MS);
      expect(titles()).toEqual(["W2 · Renamed needs your permission"]);
    });
  });

  describe("a title never shows a raw workspace id", () => {
    const RAW = /cw_[0-9a-f]/;
    const CW = "cw_0a1b2c3d-0000-4000-8000-000000000001";

    it("a tab in an unnamed context workspace is in 'Workspace'", async () => {
      useViewerStore.setState({
        workspaces: {
          [TEAM]: [ws("w1"), { id: CW, kind: "context", cwd: "/home/me/code", status: "ready" }],
        },
      });
      seedTerminalTabs(TEAM, CW, [{ session: "sid-x", name: "Tab x" }], { active: "sid-x" });
      setRoster(row("sid-x"));
      await startAway();
      setStatus("sid-x", "needs-permission");
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(titles()).toEqual(["Workspace · Tab x needs your permission"]);
      expect(titles()[0]).not.toMatch(RAW);
    });

    it.each<[string, Partial<AgentSessionRow>, string]>([
      ["named by a raw id: its handle", { displayName: CW, handle: "reviewer" }, "reviewer"],
      ["named by nothing but a raw id: 'An agent'", { displayName: CW, handle: CW }, "An agent"],
    ])("an agent with no tab, %s", async (_label, over, name) => {
      setRoster(row("sid-r", over));
      await startAway();
      useManagedSessionStore
        .getState()
        .addPendingAsk({ correlationId: "ask-user-1", sessionId: "sid-r", question: "Ship?" });
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(titles()).toEqual([`${name} has a question for you`]);
      expect(titles()[0]).not.toMatch(RAW);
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
