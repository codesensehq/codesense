// SPDX-License-Identifier: MIT
/**
 * The 1:1 agent chat's emoji button and `:` shortcode list inside the real chat overlay: a pick
 * goes in at the caret and focus goes back to the message; Escape in the picker or the list closes
 * it there and stops, so the overlay neither flips to the CLI nor interrupts the agent's turn.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@/test-utils";
import { stubInsertText } from "@/test/insert-text-stub";
import { invoke } from "@tauri-apps/api/core";
import type { AgentSessionRow } from "@/tauri/commands";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import {
  openAgentInboxRail,
  useAgentInboxRailStore,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useInboxSessionsStore } from "../hooks/use-inbox-sessions";
import { AgentChatStateContext } from "./agent-chat-state";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("sonner", () => ({ toast: vi.fn() }));

const showAgentCli = vi.hoisted(() => vi.fn());
vi.mock("@/features/viewer/stores/agent-inbox-rail-store", async (orig) => ({
  ...(await orig<typeof import("@/features/viewer/stores/agent-inbox-rail-store")>()),
  showAgentCli,
}));

const api = vi.hoisted(() => ({
  loadSessionInbox: vi.fn(),
  loadThreadInbox: vi.fn(),
  loadInboxSessions: vi.fn(),
}));
vi.mock("../api", async (orig) => ({ ...(await orig<typeof import("../api")>()), ...api }));

// The Inbox pane's prefs entry, where Recent and tone persist across a reload.
const prefs = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("@/features/dashboard/lib/dashboard-prefs", async (orig) => ({
  ...(await orig<typeof import("@/features/dashboard/lib/dashboard-prefs")>()),
  readDashboardPrefs: vi.fn(async () => ({ ...prefs.data })),
  updateDashboardPrefs: vi.fn(async (_key, fn: (d: Record<string, unknown>) => object) => {
    prefs.data = { ...prefs.data, ...fn({ ...prefs.data }) };
    return { ...prefs.data };
  }),
}));

import { resetEmojiPrefs } from "@/features/workspace-chat/lib/emoji-prefs";
import { useOrgStore } from "@/shared/stores/org-store";
import { ChatOverlay } from "./chat-overlay";
import { clearInboxDrafts } from "./inbox-view-context";

const EMOJI = readFileSync(
  resolve(process.cwd(), "src-tauri/src/http/routes/dashboard_kit/emoji.json"),
  "utf8",
);
const TEAM = { org: "acme", team: "widgets" };
const LEAD = "BUG-142#lead";
const SESSION = "sess-login-lead";

beforeEach(() => {
  clearInboxDrafts();
  vi.clearAllMocks();
  prefs.data = {};
  resetEmojiPrefs();
  useOrgStore.setState({ activeOrgSlug: TEAM.org, activeTeamName: TEAM.team });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(EMOJI)),
  );
  useAgentInboxRailStore.setState({ bySession: {} });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { [SESSION]: "claude" },
  });
  useAgentListProjectionStore.setState({
    sessions: [
      {
        handle: LEAD,
        sessionId: SESSION,
        kind: "claude",
        alive: true,
        displayName: "Login timeout lead",
        agentRevision: "builtin/claude@13",
        story: "BUG-142",
        role: "story lead",
        groupUnread: 0,
        groupReadId: 0,
      } as AgentSessionRow,
    ],
  });
  useInboxSessionsStore.setState({ sessions: null });
  api.loadInboxSessions.mockResolvedValue([{ handle: LEAD, state: "running", team: TEAM }]);
  api.loadSessionInbox.mockResolvedValue({
    dto: { handle: LEAD, roles: [], messages: [] },
    source: "live",
  });
  api.loadThreadInbox.mockImplementation(() => api.loadSessionInbox());
  // A send as the human resolves as the backend answers one, so the composer's send settles.
  vi.mocked(invoke).mockImplementation(async (cmd) =>
    cmd === "send_inbox_as_human" ? { status: "sent", messageId: 1 } : undefined,
  );
});
let insertText: ReturnType<typeof stubInsertText> | undefined;
afterEach(() => {
  insertText?.restore();
  insertText = undefined;
  vi.unstubAllGlobals();
});

/** The 1:1 chat in an agent tile whose turn is running, so Esc in its box would interrupt. */
async function openChat() {
  const interrupt = vi.fn();
  act(() => openAgentInboxRail(SESSION));
  render(
    <AgentChatStateContext.Provider value={{ interrupt, waiting: null, lastMessages: null }}>
      <ChatOverlay
        tabId="tab-1"
        sessionId={SESSION}
        teamKey="acme:widgets"
        composeRequest={0}
        size={{ width: 420, height: 700 }}
      />
    </AgentChatStateContext.Provider>,
  );
  await screen.findByRole("button", { name: "Add emoji" });
  return interrupt;
}
const box = () =>
  screen.getByTestId("chat-overlay").querySelector<HTMLTextAreaElement>(".ibx-comp textarea")!;
const emojiButton = () => screen.getByRole("button", { name: "Add emoji" });
const picker = () => document.querySelector<HTMLElement>(".cs-emoji.ep")!;
const search = () => picker().querySelector<HTMLInputElement>('input[type="search"]')!;

const shortcodes = () => document.querySelector<HTMLElement>(".cs-emoji.sc")!;
async function typeText(value: string) {
  box().focus();
  fireEvent.input(box(), { target: { value } });
  await waitFor(() => expect(shortcodes().hidden).toBe(false));
}

async function openPicker() {
  fireEvent.click(emojiButton());
  await waitFor(() => expect(document.activeElement).toBe(search()));
}

describe("the 1:1 chat's emoji button", () => {
  it("sits in the box before Send, as Add emoji, and opens the All emoji picker", async () => {
    await openChat();
    const button = emojiButton();
    expect(button.closest(".ibx-box")).not.toBeNull();
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(button).toHaveAttribute("aria-expanded", "false");
    await openPicker();
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("dialog", { name: "All emoji" })).toBe(picker());
  });

  it("inserts a pick at the caret, keeps the draft and goes back to the message", async () => {
    await openChat();
    fireEvent.change(box(), { target: { value: "ship it" } });
    box().setSelectionRange(4, 4);
    await openPicker();
    search().value = "rocket";
    search().dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() =>
      expect(picker().querySelector('[role="rowgroup"][aria-label="Results"]')).not.toBeNull(),
    );
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(picker().hidden).toBe(true);
    expect(box()).toHaveValue("ship🚀 it");
    expect(document.activeElement).toBe(box());
    expect(box().selectionStart).toBe(4 + "🚀".length);
  });

  it("Escape in the picker closes it, back to the message, with no CLI flip and no interrupt", async () => {
    const interrupt = await openChat();
    fireEvent.change(box(), { target: { value: "half a thought" } });
    await openPicker();
    fireEvent.keyDown(search(), { key: "Escape" });
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(box());
    expect(box()).toHaveValue("half a thought");
    expect(interrupt).not.toHaveBeenCalled();
    expect(showAgentCli).not.toHaveBeenCalled();
    expect(useAgentInboxRailStore.getState().bySession[SESSION]).toBeDefined();
  });

  it("Escape on the button while it is open closes it the same way", async () => {
    const interrupt = await openChat();
    await openPicker();
    emojiButton().focus();
    fireEvent.keyDown(emojiButton(), { key: "Escape" });
    expect(picker().hidden).toBe(true);
    expect(document.activeElement).toBe(box());
    expect(interrupt).not.toHaveBeenCalled();
    expect(showAgentCli).not.toHaveBeenCalled();
  });

  it("lists : shortcode matches in the emoji host, and Enter puts one in without sending", async () => {
    const interrupt = await openChat();
    await typeText("ship :thumbs");
    const list = screen.getByRole("listbox", { name: "Emoji matching :thumbs" });
    expect(list.parentElement).toHaveClass("ibx-emoji-anchor");
    expect(box()).toHaveAttribute(
      "aria-activedescendant",
      list.querySelector('[role="option"]')!.id,
    );
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue("ship 👍 ");
    expect(list.hidden).toBe(true);
    expect(document.activeElement).toBe(box());
    expect(interrupt).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => /as_human/.test(cmd))).toEqual([]);
  });

  it("Escape in the : shortcode list closes it, with no CLI flip and no interrupt", async () => {
    const interrupt = await openChat();
    await typeText("half :party");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(shortcodes().hidden).toBe(true);
    expect(box()).toHaveValue("half :party");
    expect(document.activeElement).toBe(box());
    expect(interrupt).not.toHaveBeenCalled();
    expect(showAgentCli).not.toHaveBeenCalled();
    expect(useAgentInboxRailStore.getState().bySession[SESSION]).toBeDefined();
  });

  it("↓ and ↑ move round the : shortcode list, and Tab puts the selected one in without sending", async () => {
    const interrupt = await openChat();
    await typeText("ship :thumbs");
    const rows = () => [...shortcodes().querySelectorAll<HTMLElement>('[role="option"]')];
    const selected = () => rows().find((r) => r.getAttribute("aria-selected") === "true");
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(selected()).toBe(rows()[1]);
    expect(box()).toHaveAttribute("aria-activedescendant", rows()[1]!.id);
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(selected()).toBe(rows()[0]);
    fireEvent.keyDown(box(), { key: "ArrowUp" });
    expect(selected()).toBe(rows()[1]);
    fireEvent.keyDown(box(), { key: "Tab" });
    expect(box()).toHaveValue("ship 👎 ");
    expect(document.activeElement).toBe(box());
    expect(interrupt).not.toHaveBeenCalled();
    expect(vi.mocked(invoke).mock.calls.filter(([cmd]) => /as_human/.test(cmd))).toEqual([]);
  });

  it("Escape closes the : shortcode list, then Enter sends the message as typed", async () => {
    const interrupt = await openChat();
    await typeText("half :party");
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(shortcodes().hidden).toBe(true);
    fireEvent.keyDown(box(), { key: "Enter" });
    await waitFor(() =>
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(([cmd]) => /as_human/.test(cmd))
          .map(([, args]) => args),
      ).toEqual([expect.objectContaining({ text: "half :party" })]),
    );
    expect(interrupt).not.toHaveBeenCalled();
  });

  it("does not open the : shortcode list after a word character", async () => {
    await openChat();
    box().focus();
    fireEvent.input(box(), { target: { value: "a:bc" } });
    await act(async () => {});
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("the 1:1 chat's Recent and skin tone across a reload", () => {
  /** A reload: the composer goes and the session's memory with it; the prefs stay. */
  function reload(unmount: () => void) {
    unmount();
    resetEmojiPrefs();
  }
  const recent = () =>
    [...picker().querySelectorAll('[role="rowgroup"][aria-label="Recent"] [role="gridcell"]')].map(
      (cell) => cell.textContent,
    );

  it("keeps a pick in Recent, first", async () => {
    await openChat();
    await openPicker();
    search().value = "rocket";
    search().dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() =>
      expect(picker().querySelector('[role="rowgroup"][aria-label="Results"]')).not.toBeNull(),
    );
    fireEvent.keyDown(search(), { key: "Enter" });
    await waitFor(() => expect(prefs.data.reactionRecents).toEqual([["🚀", "rocket", 0]]));
    reload(cleanup);
    await openChat();
    await openPicker();
    await waitFor(() => expect(recent()[0]).toBe("🚀"));
  });

  it("keeps the skin tone, and a shortcode goes in toned", async () => {
    await openChat();
    await openPicker();
    fireEvent.click(picker().querySelector(".ep-tone")!);
    fireEvent.click(screen.getByRole("radio", { name: "Medium" }));
    await waitFor(() => expect(prefs.data.skinTone).toBe(3));
    reload(cleanup);
    await openChat();
    await waitFor(() => expect(prefs.data.skinTone).toBe(3));
    await typeText(":thumbs");
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(box()).toHaveValue("👍🏽 ");
  });
});

describe("an emoji insert through the browser's undo stack (an agent's chat)", () => {
  async function pickRocket() {
    fireEvent.change(box(), { target: { value: "hi there" } });
    box().setSelectionRange(3, 8);
    await openPicker();
    search().value = "rocket";
    search().dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() =>
      expect(picker().querySelector('[role="rowgroup"][aria-label="Results"]')).not.toBeNull(),
    );
    fireEvent.keyDown(search(), { key: "Enter" });
  }

  it("puts a shortcode in as one insertText and one input event, with the draft following", async () => {
    insertText = stubInsertText();
    await openChat();
    await typeText("ship :thumbs");
    insertText.inputs.count = 0;
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(insertText.calls).toEqual([
      { args: ["insertText", false, "👍 "], focused: true, start: 5, end: 12 },
    ]);
    expect(insertText.inputs.count).toBe(1);
    expect(insertText.writes).not.toHaveBeenCalled();
    expect(box()).toHaveValue("ship 👍 ");
    expect(shortcodes().hidden).toBe(true);
  });

  it("puts a picker pick in over the selection as one insertText and one input event", async () => {
    insertText = stubInsertText();
    await openChat();
    fireEvent.change(box(), { target: { value: "hi there" } });
    box().setSelectionRange(3, 8);
    insertText.inputs.count = 0;
    await pickRocket();
    expect(insertText.calls.map((c) => ({ ...c, focused: undefined }))).toEqual([
      { args: ["insertText", false, "🚀"], focused: undefined, start: 3, end: 8 },
    ]);
    expect(insertText.calls[0]!.focused).toBe(true);
    expect(insertText.inputs.count).toBe(1);
    expect(insertText.writes).not.toHaveBeenCalled();
    expect(box()).toHaveValue("hi 🚀");
    expect(document.activeElement).toBe(box());
  });

  it.each(["refuses", "throws", "absent"] as const)(
    "writes a pick's value once, with no input event, when execCommand %s",
    async (mode) => {
      insertText = stubInsertText(mode);
      await openChat();
      await pickRocket();
      expect(box()).toHaveValue("hi 🚀");
      expect(insertText.writes).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["refuses", "throws", "absent"] as const)(
    "writes a shortcode's value once when execCommand %s",
    async (mode) => {
      insertText = stubInsertText(mode);
      await openChat();
      await typeText("ship :thumbs");
      fireEvent.keyDown(box(), { key: "Enter" });
      expect(box()).toHaveValue("ship 👍 ");
      expect(insertText.writes).toHaveBeenCalledTimes(1);
    },
  );
});
