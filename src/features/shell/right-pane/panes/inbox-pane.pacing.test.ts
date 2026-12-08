// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The pane's own script on a stub `window.codesense`, under fake timers, so the test owns the
// pane's clock. The seam tests drive the same pane through the real bridge.
const PANE = readFileSync(resolve(__dirname, "../__fixtures__/inbox-pane.html"), "utf8");
const page = new DOMParser().parseFromString(PANE, "text/html");
const SCRIPT = [...page.querySelectorAll("script:not([src])")].map((s) => s.textContent).join(";");
// The kit chat bundle the pane loads from /kit/v1/chat.js, for the GIF picker.
const CHAT_JS = readFileSync(
  resolve(__dirname, "../../../../../src-tauri/src/http/routes/dashboard_kit/chat.js"),
  "utf8",
);

const TEAM = { org: "acme", team: "web" };
type Row = { id: number; from: string; to: string; unread: boolean };
type Scope = "all-teams" | "team";

function boot(rows: Row[], scope: Scope, { gifs = false } = {}) {
  const nudges = new Set<(change: unknown) => void>();
  const shows = new Set<(shown: boolean) => void>();
  const intents = new Set<(intent: unknown) => void>();
  // The sessions and agent-definition views the pane watches, and the legacy agents callback.
  const sessionWatchers = new Set<(s: unknown) => void>();
  const definitionWatchers = new Set<(s: unknown) => void>();
  const agentWatchers = new Set<() => void>();
  let running: Record<string, unknown>[] = [{ handle: "Mia", state: "idle" }];
  let roleRows: unknown[] = [];
  // When each list read started, on the pane's monotonic clock.
  const readAt: number[] = [];
  const view = () => {
    const messages = rows.map((m) => ({
      ...m,
      messageId: m.id,
      toHuman: m.to === "human",
      fromName: m.from,
      toName: m.to,
      team: TEAM,
      conversation: m.from === "human" ? m.to : m.from,
      text: "Message " + m.id,
      createdAtMs: m.id * 1000,
      contentType: "markdown",
    }));
    const conversations = new Map<string, Record<string, unknown>>();
    for (const m of messages) {
      const c = conversations.get(m.conversation) ?? {
        with: m.conversation,
        team: TEAM,
        unread: 0,
        messageCount: 0,
      };
      c.messageCount = (c.messageCount as number) + 1;
      if (m.to === "human" && m.unread) c.unread = (c.unread as number) + 1;
      Object.assign(c, { lastMessageId: m.id, lastAt: m.createdAtMs, lastPreview: m.text });
      conversations.set(m.conversation, c);
    }
    return { messages, conversations: [...conversations.values()], hasMore: false };
  };
  const cs = {
    context: vi.fn(async () => ({
      org: TEAM.org,
      team: scope === "team" ? TEAM.team : null,
      inboxScope: scope,
      activeTeam: TEAM,
      inboxTeams: [TEAM],
    })),
    prefs: vi.fn(async () => ({})),
    setPrefs: vi.fn(async () => ({})),
    inboxRollup: vi.fn(async () => {
      readAt.push(performance.now());
      return view();
    }),
    inbox: vi.fn(async (query: { scope?: string }) => {
      if (query.scope === "to-human") readAt.push(performance.now());
      const all = view();
      if (query.scope === "to-human")
        return { ...all, messages: all.messages.filter((m) => m.toHuman) };
      if (query.scope === "to-agents")
        return { ...all, messages: all.messages.filter((m) => !m.toHuman) };
      return all;
    }),
    roles: vi.fn(async () => ({ roles: roleRows })),
    humanStatus: vi.fn(async () => ({ status: "online", note: "" })),
    agents: vi.fn(async (): Promise<unknown[]> => []),
    // Mia runs, so the composer can reply to her.
    subscribe: vi.fn(async (topic: string, options?: { onChange: (s: unknown) => void }) => {
      // The GIF picker's consent read: GIPHY allowed.
      if (topic === "ui:gif") return { snapshot: [{ id: "ui:gif", consent: { giphy: true } }] };
      const { onChange } = options!;
      const watchers = topic === "sessions" ? sessionWatchers : definitionWatchers;
      watchers.add(onChange);
      onChange({ snapshot: topic === "sessions" ? running : [] });
      return {};
    }),
    unsubscribe: vi.fn(async () => {}),
    act: vi.fn(async (verb: string) =>
      verb === "sendAsHuman" || verb === "replyAsHuman"
        ? { status: "sent" }
        : verb === "gifProvider"
          ? { status: "ok", provider: "giphy" }
          : verb === "gifSearch"
            ? { status: "ok", provider: "giphy", candidates: [] }
            : {},
    ),
    setBadge: vi.fn(),
    onInboxChanged: (cb: (change: unknown) => void) => nudges.add(cb),
    onVisibility: (cb: (shown: boolean) => void) => shows.add(cb),
    onIntent: (cb: (intent: unknown) => void) => intents.add(cb),
    onCommand: () => {},
    onMenuAction: () => {},
    onFocusIn: () => {},
    onTeardown: () => {},
    // The page shim fires this on every sessions delta.
    onAgentsChanged: (cb: () => void) => agentWatchers.add(cb),
    openFile: vi.fn(),
    ready: vi.fn(),
  };
  document.head.innerHTML = page.head.innerHTML;
  document.body.innerHTML = page.body.innerHTML;
  (window as unknown as { codesense: typeof cs }).codesense = cs;
  // The pane's reactions are the kit's, so every boot has the bundle; only the GIF boot keeps its picker.
  (cs as { kit?: object }).kit = {};
  new Function(CHAT_JS)();
  if (!gifs)
    delete (cs as unknown as { kit: { chat: { gifPicker?: unknown } } }).kit.chat.gifPicker;
  new Function(SCRIPT)();
  // The list read each refresh makes: the rollup across teams, or the team's to-human page.
  const reads = () =>
    scope === "all-teams"
      ? cs.inboxRollup.mock.calls.length
      : cs.inbox.mock.calls.filter(([q]) => q.scope === "to-human").length;
  return {
    cs,
    rows,
    reads,
    readAt,
    nudge: (ids?: number[], team = TEAM) =>
      nudges.forEach((cb) => cb(ids ? { changes: [{ team, messageIds: ids }] } : {})),
    // A sessions delta: the sessions view changes, and the shim's agents callback fires.
    sessionsDelta: (rows: Record<string, unknown>[] = running) => {
      running = rows;
      sessionWatchers.forEach((cb) => cb({ snapshot: rows }));
      agentWatchers.forEach((cb) => cb());
    },
    definitionsChanged: (delta?: unknown) =>
      definitionWatchers.forEach((cb) =>
        (cb as (s: unknown, d?: unknown) => void)({ snapshot: [] }, delta),
      ),
    setRoles: (rows: unknown[]) => (roleRows = rows),
    show: (shown: boolean) => shows.forEach((cb) => cb(shown)),
    intent: (intent: unknown) => intents.forEach((cb) => cb(intent)),
    listRows: () => document.querySelectorAll(".ib-row").length,
    view: () => document.getElementById("inbox")!.dataset.view,
  };
}

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = "";
  document.body.innerHTML = "";
});

describe("inbox pane refresh pacing", () => {
  async function shown(seed: Row[], scope: Scope = "all-teams") {
    const rows = seed.map((r) => ({ ...r }));
    const p = boot(rows, scope);
    p.show(true);
    await settle(50);
    expect(p.listRows()).toBe(new Set(rows.map((r) => (r.from === "human" ? r.to : r.from))).size);
    await settle(2000);
    vi.clearAllMocks();
    p.readAt.length = 0;
    return p;
  }
  const MIA: Row = { id: 1, from: "Mia", to: "human", unread: true };
  const SENT: Row = { id: 2, from: "human", to: "Mia", unread: false };

  it.each<Scope>(["all-teams", "team"])(
    "coalesces 100 nudges for agents' mail in one second into at most two reads (%s)",
    async (scope) => {
      const p = await shown([MIA], scope);
      for (let i = 0; i < 100; i++) {
        p.nudge([100 + i]);
        await settle(10);
      }
      await settle(2000);
      // A leading read and one trailing read, then idle: no timer keeps reading.
      expect(p.reads()).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
      await settle(10_000);
      expect(p.reads()).toBe(2);
    },
  );

  it("keeps an agent burst mixed with changes to the human's loaded mail at two reads a second", async () => {
    const p = await shown([MIA, SENT]);
    for (let i = 0; i < 300; i++) {
      p.nudge(i % 7 ? [100 + i] : [1]);
      await settle(10);
    }
    await settle(2000);
    expect(p.readAt.length).toBeGreaterThanOrEqual(3);
    // No second-long span holds more than two reads.
    for (let i = 2; i < p.readAt.length; i++)
      expect(p.readAt[i] - p.readAt[i - 2]).toBeGreaterThanOrEqual(1000);
  });

  it("doesn't skip the window for changes to the human's own sent mail", async () => {
    const p = await shown([MIA, SENT]);
    p.nudge([100]);
    await settle(30);
    p.nudge([2]);
    await settle(300);
    expect(p.reads()).toBe(1);
    await settle(700);
    expect(p.reads()).toBe(2);
  });

  it.each<Scope>(["all-teams", "team"])(
    "60 sessions deltas with no inbox nudge make 0 list reads and no agents read (%s)",
    async (scope) => {
      const p = await shown([MIA], scope);
      for (let i = 0; i < 60; i++) {
        p.sessionsDelta([{ handle: "Mia", state: "idle", spend: i }]);
        await settle(1000);
      }
      // Rows churn on every delta; the pane's facts (handles, states, roles, names) don't.
      expect(p.reads()).toBe(0);
      expect(p.cs.roles).not.toHaveBeenCalled();
      expect(p.cs.humanStatus).not.toHaveBeenCalled();
      expect(p.cs.agents).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("redraws presence on a sessions change without a list read, and reads roles only", async () => {
    const p = await shown([MIA]);
    p.sessionsDelta([
      { handle: "Mia", state: "idle" },
      { handle: "Lee", state: "idle" },
    ]);
    await settle(30);
    // The running handles changed: one roles read, nothing else.
    expect(p.cs.roles).toHaveBeenCalledTimes(1);
    expect(p.reads()).toBe(0);
    expect(p.cs.humanStatus).not.toHaveBeenCalled();
    await settle(2000);
    p.sessionsDelta([
      { handle: "Mia", state: "idle" },
      { handle: "Lee", state: "working" },
    ]);
    await settle(2000);
    expect(p.cs.roles).toHaveBeenCalledTimes(1);
    p.sessionsDelta([
      { handle: "Mia", state: "idle" },
      { handle: "Lee", state: "exited" },
    ]);
    await settle(30);
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
    expect(p.reads()).toBe(0);
  });

  it("shows a role claimed after its session starts within the 5 s settle retry, then stops", async () => {
    const p = await shown([MIA]);
    // The session starts with a launcher role label, but its claim hasn't landed yet.
    p.sessionsDelta([
      { handle: "Mia", state: "idle" },
      { handle: "Rev", state: "idle", role: "reviewer" },
    ]);
    await settle(30);
    expect(p.cs.roles).toHaveBeenCalledTimes(1);
    p.setRoles([
      { role: "reviewer", registrations: [{ instanceId: "Rev", live: true, instanceName: "Rev" }] },
    ]);
    await settle(5000);
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
    expect(p.reads()).toBe(0);
    await settle(30_000);
    // Registered now: no more reads, and no timer left.
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reloads faces on an agent-definitions change only", async () => {
    const p = await shown([MIA]);
    p.cs.agents.mockResolvedValueOnce([{ key: "a/b", name: "Mia", avatar: "#123456" }]);
    p.definitionsChanged();
    await settle(30);
    expect(p.cs.agents).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) p.sessionsDelta([{ handle: "Mia", state: "idle", spend: i }]);
    await settle(2000);
    expect(p.cs.agents).toHaveBeenCalledTimes(1);
  });

  it("re-reads roles alone on a compatibility delta, and faces only when a definition moved", async () => {
    const p = await shown([MIA]);
    const compat = { id: "compatibility", rowType: "compatibility", activityRevision: 2 };
    p.definitionsChanged({ upserts: [compat], removes: [] });
    await settle(30);
    expect(p.cs.roles).toHaveBeenCalledTimes(1);
    expect(p.reads()).toBe(0);
    expect(p.cs.agents).not.toHaveBeenCalled();
    expect(p.cs.humanStatus).not.toHaveBeenCalled();
    p.definitionsChanged({
      upserts: [{ id: "definition:a/b", rowType: "definition" }],
      removes: [],
    });
    await settle(30);
    expect(p.cs.agents).toHaveBeenCalledTimes(1);
    expect(p.cs.roles).toHaveBeenCalledTimes(1);
  });

  // A registered holder needs no settle re-read: a roles result that wrongly lands over a newer
  // one forgets the registration, and the 5 s settle then reads again.
  const REVIEWER = [
    { role: "reviewer", registrations: [{ instanceId: "Rev", live: true, instanceName: "Rev" }] },
  ];
  const WITH_REV = [
    { handle: "Mia", state: "idle" },
    { handle: "Rev", state: "idle", role: "reviewer" },
  ];

  it("keeps a newer refresh's roles when an older roles read lands after it", async () => {
    const p = await shown([MIA]);
    let release!: (v: unknown) => void;
    p.cs.roles.mockImplementationOnce(() => new Promise((r) => (release = r)) as never);
    p.sessionsDelta(WITH_REV);
    await settle(30);
    p.setRoles(REVIEWER);
    p.nudge([100]);
    await settle(1500);
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
    release({ roles: [] });
    await settle(5000);
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
  });

  it("keeps a newer roles read when an older refresh lands after it", async () => {
    const p = await shown([MIA]);
    let release!: (v: unknown) => void;
    p.cs.roles.mockImplementationOnce(() => new Promise((r) => (release = r)) as never);
    p.nudge([100]);
    await settle(30);
    p.setRoles(REVIEWER);
    p.sessionsDelta(WITH_REV);
    await settle(30);
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
    release({ roles: [] });
    await settle(5000);
    expect(p.cs.roles).toHaveBeenCalledTimes(2);
  });

  it("refreshes a team named by a team-wide nudge with no message ids", async () => {
    const p = await shown([MIA], "team");
    p.nudge([]);
    await settle(30);
    expect(p.reads()).toBe(1);
  });

  it("shows mail nudged inside a sessions burst within the 1,000 ms bar (1,250 ms in a burst)", async () => {
    const p = await shown([MIA]);
    p.rows.push({ id: 3, from: "Lee", to: "human", unread: true });
    p.nudge([3]);
    for (let i = 0; i < 5; i++) p.sessionsDelta([{ handle: "Mia", state: "idle", spend: i }]);
    await settle(30);
    expect(p.listRows()).toBe(2);
    p.nudge([100]);
    await settle(30);
    p.rows.push({ id: 4, from: "Kai", to: "human", unread: true });
    p.nudge([4]);
    for (let i = 0; i < 40; i++) {
      p.sessionsDelta([{ handle: "Mia", state: "idle", spend: 10 + i }]);
      p.nudge([200 + i]);
      await settle(25);
    }
    await settle(250);
    expect(p.listRows()).toBe(3);
  });

  it("paces on the monotonic clock, so a wall clock stepped back doesn't stall it", async () => {
    const p = await shown([MIA]);
    p.nudge([100]);
    await settle(30);
    vi.setSystemTime(Date.now() - 60_000);
    p.nudge([101]);
    await settle(1000);
    expect(p.reads()).toBe(2);
  });

  it("skips nudges that name only another team's rows on a single-team pane", async () => {
    const p = await shown([MIA], "team");
    p.nudge([9], { org: "acme", team: "ops" });
    await settle(2000);
    expect(p.reads()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows new mail at once on the first nudge after a quiet second", async () => {
    const p = await shown([MIA]);
    p.rows.push({ id: 3, from: "Lee", to: "human", unread: true });
    p.nudge([3]);
    await settle(30);
    expect(p.reads()).toBe(1);
    expect(p.listRows()).toBe(2);
  });

  it("shows the human's mail within a second of its nudge inside a burst of agents' mail", async () => {
    const p = await shown([MIA]);
    p.nudge([100]);
    await settle(30);
    p.rows.push({ id: 3, from: "Lee", to: "human", unread: true });
    p.nudge([3]);
    for (let i = 0; i < 20; i++) {
      p.nudge([101 + i]);
      await settle(10);
    }
    expect(p.listRows()).toBe(1);
    // 1,000 ms after the human's mail was nudged, leaving a quarter second for the read.
    await settle(800);
    expect(p.listRows()).toBe(2);
    expect(p.reads()).toBe(2);
  });

  it("waits only 250 ms for a change to a loaded row of the human's mail", async () => {
    const p = await shown([MIA]);
    p.nudge([100]);
    await settle(30);
    expect(p.reads()).toBe(1);
    p.rows[0].unread = false;
    p.nudge([1]);
    await settle(200);
    expect(p.reads()).toBe(1);
    await settle(50);
    expect(p.reads()).toBe(2);
  });

  it("leaves a refresh the human starts out of the two-reads-a-second cap", async () => {
    const p = await shown([MIA, SENT]);
    p.nudge([100]);
    await settle(30);
    p.intent({ conversation: "Mia", org: TEAM.org, team: TEAM.team });
    await settle(30);
    expect(p.reads()).toBe(2);
    // 250 ms after the human's read, not a second after the nudge read before it.
    p.nudge([1]);
    await settle(200);
    expect(p.reads()).toBe(2);
    await settle(60);
    expect(p.reads()).toBe(3);
  });

  it("does no list refresh while hidden, re-reads the badge only for unread changes, and refreshes once on show", async () => {
    const p = await shown([MIA, SENT]);
    p.show(false);
    await settle(2000);
    vi.clearAllMocks();
    const listBefore = document.querySelector(".ib-rows")!.innerHTML;

    // A change to the human's own sent message cannot change their unread set.
    for (let i = 0; i < 20; i++) p.nudge([2]);
    await settle(2000);
    expect(p.reads()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    // New mail for the human: badge reads only, paced like the list.
    p.rows.push({ id: 3, from: "Lee", to: "human", unread: true });
    for (let i = 0; i < 50; i++) {
      p.nudge([3]);
      await settle(10);
    }
    await settle(2000);
    expect(p.reads()).toBeGreaterThanOrEqual(1);
    expect(p.reads()).toBeLessThanOrEqual(2);
    expect(p.cs.setBadge).toHaveBeenLastCalledWith({ count: 2 });
    expect(document.querySelector(".ib-rows")!.innerHTML).toBe(listBefore);
    expect(vi.getTimerCount()).toBe(0);

    // A nudge that names no rows could be anything, so it re-reads the badge.
    vi.clearAllMocks();
    p.nudge();
    await settle(30);
    expect(p.reads()).toBe(1);

    vi.clearAllMocks();
    p.show(true);
    await settle(30);
    expect(p.reads()).toBe(1);
    expect(p.listRows()).toBe(2);
    await settle(2000);
    expect(p.reads()).toBe(1);
  });

  it("re-reads a hidden badge when a loaded row of the human's mail changes", async () => {
    const p = await shown([MIA, SENT]);
    p.show(false);
    await settle(2000);
    vi.clearAllMocks();
    p.rows[0].unread = false;
    p.nudge([1]);
    await settle(30);
    expect(p.reads()).toBe(1);
    expect(p.cs.setBadge).toHaveBeenLastCalledWith(null);
  });

  it("retries a failed hidden badge read on the next nudge, without a timer meanwhile", async () => {
    const p = await shown([MIA, SENT]);
    p.show(false);
    await settle(2000);
    vi.clearAllMocks();
    p.cs.inboxRollup.mockRejectedValueOnce(new Error("offline"));
    p.nudge([3]);
    await settle(30);
    expect(p.reads()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    // This change alone couldn't touch the unread set, but the owed read runs.
    await settle(2000);
    p.nudge([2]);
    await settle(30);
    expect(p.reads()).toBe(2);
    expect(p.cs.setBadge).toHaveBeenLastCalledWith({ count: 1 });
  });

  describe("refreshes the human starts run at once inside the pacing window", () => {
    async function insideWindow() {
      const p = await shown([MIA, SENT]);
      p.nudge([100]);
      await settle(30);
      p.nudge([101]);
      await settle(30);
      expect(p.reads()).toBe(1);
      return p;
    }

    it("Retry", async () => {
      const p = await shown([MIA]);
      p.cs.inboxRollup.mockRejectedValueOnce(new Error("offline"));
      p.nudge([100]);
      await settle(30);
      const retry = [...document.querySelectorAll<HTMLButtonElement>("#list-notice button")].find(
        (b) => b.textContent === "Retry",
      );
      expect(retry).toBeDefined();
      p.nudge([101]);
      await settle(30);
      // The nudge waits for the window; Retry doesn't.
      expect(p.reads()).toBe(1);
      retry!.click();
      await settle(30);
      expect(p.reads()).toBe(2);
      expect(document.querySelector("#list-notice")!.textContent).not.toContain("offline");
    });

    it("opening a thread from a host intent", async () => {
      const p = await insideWindow();
      expect(p.view()).not.toBe("thread");
      p.intent({ conversation: "Mia", org: TEAM.org, team: TEAM.team });
      await settle(30);
      expect(p.reads()).toBe(2);
      expect(p.view()).toBe("thread");
    });

    it("opening a thread whose mail lands while the read is in flight", async () => {
      const p = await insideWindow();
      await settle(2000);
      vi.clearAllMocks();
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const read = p.cs.inboxRollup.getMockImplementation()!;
      p.cs.inboxRollup.mockImplementationOnce(async () => {
        const result = await read();
        await held;
        return result;
      });
      p.nudge([102]);
      await settle(30);
      expect(p.reads()).toBe(1);
      // Lee's first mail lands after the held read took its snapshot.
      p.intent({ conversation: "Lee", org: TEAM.org, team: TEAM.team });
      p.rows.push({ id: 3, from: "Lee", to: "human", unread: true });
      p.nudge([3]);
      release();
      await settle(30);
      expect(p.reads()).toBe(2);
      expect(p.view()).toBe("thread");
      expect(document.getElementById("thread-name")!.textContent).toBe("Lee");
    });

    it("opening a message whose mail lands while the read is in flight", async () => {
      const p = await shown([MIA], "team");
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const read = p.cs.inbox.getMockImplementation()!;
      p.cs.inbox.mockImplementation(async (query) => {
        const result = await read(query);
        if (query.scope === "to-human") await held;
        return result;
      });
      p.nudge([100]);
      await settle(30);
      p.intent({ messageId: 3, conversation: "Mia", org: TEAM.org, team: TEAM.team });
      p.rows.push({ id: 3, from: "Mia", to: "human", unread: true });
      p.nudge([3]);
      release();
      p.cs.inbox.mockImplementation(read);
      await settle(30);
      // The read that missed the message waits for one more before it opens the thread.
      expect(p.reads()).toBe(2);
      expect(document.getElementById("message-3")?.classList.contains("ib-target")).toBe(true);
    });

    it("gives a new host intent its own wait for its mail", async () => {
      const p = await shown([MIA]);
      const read = p.cs.inboxRollup.getMockImplementation()!;
      const gates: Array<() => void> = [];
      p.cs.inboxRollup.mockImplementation(async () => {
        const result = await read();
        await new Promise<void>((resolve) => gates.push(resolve));
        return result;
      });
      p.nudge([100]);
      await settle(30);
      // Lee isn't listed when the first read lands, so the intent waits for one more read.
      p.intent({ conversation: "Lee", org: TEAM.org, team: TEAM.team });
      p.nudge([101]);
      gates.shift()!();
      await settle(30);
      expect(p.reads()).toBe(2);
      // A new intent arrives during that read, and Ori's mail lands after it took its snapshot.
      p.intent({ conversation: "Ori", org: TEAM.org, team: TEAM.team });
      p.rows.push({ id: 4, from: "Ori", to: "human", unread: true });
      p.nudge([4]);
      gates.shift()!();
      await settle(30);
      p.cs.inboxRollup.mockImplementation(read);
      gates.splice(0).forEach((open) => open());
      await settle(30);
      expect(p.view()).toBe("thread");
      expect(document.getElementById("thread-name")!.textContent).toBe("Ori");
    });

    it("keeps an intent parked through failing reads without retrying at once", async () => {
      const p = await shown([MIA]);
      let fail!: (error: Error) => void;
      p.cs.inboxRollup.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
      p.nudge([100]);
      await settle(30);
      expect(p.reads()).toBe(1);
      p.intent({ conversation: "Lee", org: TEAM.org, team: TEAM.team });
      p.nudge([101]);
      // A failing host still takes a moment to answer, so nudges land during each read.
      p.cs.inboxRollup.mockImplementation(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error("offline")), 20)),
      );
      fail(new Error("offline"));
      for (let i = 0; i < 100; i++) {
        p.nudge([102 + i]);
        await settle(10);
      }
      // Paced retries only: one a second, not one per 25 ms.
      expect(p.reads()).toBeLessThanOrEqual(2);
    });

    it("sending", async () => {
      const p = await shown([MIA, SENT]);
      p.intent({ conversation: "Mia", org: TEAM.org, team: TEAM.team, focusComposer: true });
      await settle(30);
      expect(p.view()).toBe("thread");
      await settle(2000);
      vi.clearAllMocks();
      p.nudge([100]);
      await settle(30);
      expect(p.reads()).toBe(1);
      const draft = document.getElementById("draft") as HTMLTextAreaElement;
      draft.value = "On it";
      draft.dispatchEvent(new Event("input"));
      document.getElementById("composer")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await settle(30);
      expect(p.cs.act).toHaveBeenCalledWith("replyAsHuman", expect.anything());
      expect(p.reads()).toBe(2);
    });
  });

  it("the GIF picker adds no reads: nothing until it opens, then one gifSearch per typing pause", async () => {
    const p = boot([MIA], "all-teams", { gifs: true });
    p.show(true);
    await settle(2500);
    const gifVerbs = () =>
      p.cs.act.mock.calls.filter(([verb]) => verb.startsWith("gif")).map(([verb]) => verb);
    const gifReads = () => p.cs.subscribe.mock.calls.filter(([topic]) => topic === "ui:gif");
    for (let i = 0; i < 20; i++) {
      p.nudge([100 + i]);
      await settle(50);
    }
    await settle(2000);
    expect(gifVerbs()).toEqual([]);
    expect(gifReads()).toEqual([]);
    document.getElementById("gif")!.click();
    await settle(0);
    expect(gifVerbs()).toEqual(["gifProvider"]);
    expect(gifReads()).toHaveLength(1);
    const input = document.querySelector<HTMLInputElement>(".gp-input")!;
    for (const text of ["s", "sh", "shi", "ship", "ship i", "ship it"]) {
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle(150);
    }
    expect(gifVerbs()).toEqual(["gifProvider"]);
    await settle(400);
    expect(p.cs.act.mock.calls.filter(([verb]) => verb === "gifSearch")).toEqual([
      ["gifSearch", { query: "ship it", limit: 10, provider: "giphy" }],
    ]);
    await settle(10_000);
    expect(gifVerbs()).toEqual(["gifProvider", "gifSearch"]);
  });
});
