// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import type { RoleQueue } from "@/tauri/commands";

import { createMockBackend } from "../mock-backend";
import { resolveScenario } from "../scenario";
import {
  agentTeamActivitySnapshots,
  agentTeamInboxHandlers,
  MOCK_GIF_ERRORS,
  MOCK_GIF_KEY,
  mockGifWorld,
  type MockGifWorld,
  type MockInboxRow,
  agentTeamsOrgHandlers,
  agentTeamSessions,
  HEADLESS_HANDLE,
  RELAY_LIVE_SESSION,
  roleChatInboxRows,
  SECOND_ORG_SLUG,
  SECOND_TEAM_KEY,
  SECOND_TEAM_STATUSES,
} from "./agents-team";

type Row = {
  id: number;
  from: string;
  to: string | null;
  toRole: string | null;
  unread: boolean;
  attachments?: unknown[];
};

function handlers(options: Parameters<typeof agentTeamInboxHandlers>[1] = {}) {
  return agentTeamInboxHandlers(() => {}, options) as unknown as Record<
    string,
    (args: Record<string, unknown>) => unknown
  >;
}
const rollup = (h: ReturnType<typeof handlers>) =>
  (h.list_inbox_rollup!({}) as { messages: Row[] }).messages;

describe("agent team inbox mock: parity with the real human send and status", () => {
  it("supplies the chosen team's complete role directory through the assembled mock backend", async () => {
    const invoke = createMockBackend(resolveScenario(""), "?agents=team");
    const roles = (await invoke("agent_read_roles")) as { roles: RoleQueue[] };
    expect(roles.roles.map((r) => r.role)).toContain("reviewer");
    expect(roles.roles.every((r) => Array.isArray(r.registrations))).toBe(true);
    expect(roles.roles.find((r) => r.role === "triage")?.counts).toEqual({
      pending: 1,
      claimed: 1,
      accepted: 1,
      acknowledged: 1,
    });
    expect(await invoke("agent_read_roles", { team: { org: "elsewhere", team: "empty" } })).toEqual(
      {
        roles: [],
      },
    );
  });

  it("refuses a blank recipient and a role named human", () => {
    const h = handlers();
    for (const to of ["", "@", "@  "])
      expect(h.send_inbox_as_human!({ to, text: "hi" })).toMatchObject({ status: "invalid" });
    expect(h.send_inbox_as_human!({ to: "#human", text: "hi" })).toMatchObject({
      status: "invalid",
    });
  });

  it("reads the message a send answers", () => {
    const h = handlers();
    const unread = rollup(h).find((m) => m.to === "human" && m.unread);
    expect(unread).toBeDefined();
    const sent = h.send_inbox_as_human!({ to: "#triage", text: "on it", inReplyTo: unread!.id });
    expect(sent).toMatchObject({ status: "sent" });
    expect(rollup(h).find((m) => m.id === unread!.id)?.unread).toBe(false);
  });

  it("sends the person's GIF with blank text, and refuses it to a role or as a path", () => {
    const h = handlers();
    const media = {
      url: "https://media.giphy.com/media/mockgif1/giphy.gif",
      alt: "A cat",
      provider: "giphy",
      providerId: "mockgif1",
    };
    const session = rollup(h).find((m) => m.to === "human")!;
    const sent = h.send_inbox_as_human!({ to: `@${session.from}`, text: "", media }) as {
      messageId: number;
    };
    expect(sent).toMatchObject({ status: "sent" });
    const reply = h.reply_as_human!({ messageId: session.id, text: " ", media }) as {
      messageId: number;
    };
    expect(reply).toMatchObject({ status: "sent" });
    for (const id of [sent.messageId, reply.messageId]) {
      expect(rollup(h).find((m) => m.id === id)?.attachments).toEqual([
        expect.objectContaining({ alt: "A cat", state: "pending", provider: "giphy" }),
      ]);
    }
    expect(h.send_inbox_as_human!({ to: "#triage", text: "", media })).toMatchObject({
      status: "invalid",
    });
    expect(
      h.send_inbox_as_human!({
        to: "#triage",
        text: "hi",
        media: { path: "/tmp/a.gif", alt: "a" },
      }),
    ).toMatchObject({ status: "invalid" });
    expect(h.send_inbox_as_human!({ to: `@${session.from}`, text: "" })).toMatchObject({
      status: "invalid",
    });
  });

  it("sends a reply to the message's Reply-To, and refuses the person's GIF to a role queue", () => {
    const base = { fromName: "Triage", toName: "human", text: "q", createdAtMs: 0, unread: false };
    const extraRows: MockInboxRow[] = [
      { ...base, messageId: 901, from: "BUG-151#triage", to: "human", inReplyTo: null },
      { ...base, messageId: 902, from: "BUG-151#triage", to: "human", inReplyTo: null },
      { ...base, messageId: 903, from: "BUG-151#triage", to: "human", inReplyTo: null },
    ];
    extraRows[0]!.replyTo = "role:reviewer";
    extraRows[1]!.replyTo = "role:human";
    const h = handlers({ extraRows });
    const media = { url: "https://media.giphy.com/media/mockgif1/giphy.gif", alt: "A cat" };
    expect(h.reply_as_human!({ messageId: 901, text: "here", media })).toEqual({
      status: "invalid",
      message: "Not sent: media can't go to a role queue.",
    });
    const text = h.reply_as_human!({ messageId: 901, text: "here" }) as { messageId: number };
    expect(text).toMatchObject({ status: "sent" });
    expect(rollup(h).find((m) => m.id === text.messageId)).toMatchObject({
      to: null,
      toRole: "reviewer",
    });
    // `role:human` still means the person, and a GIF there is fine.
    expect(h.reply_as_human!({ messageId: 902, text: "", media })).toMatchObject({
      status: "sent",
    });
    const plain = h.reply_as_human!({ messageId: 903, text: "", media }) as { messageId: number };
    expect(rollup(h).find((m) => m.id === plain.messageId)).toMatchObject({
      to: "BUG-151#triage",
      attachments: [expect.objectContaining({ alt: "A cat" })],
    });
  });

  it("answers the Inbox pane's GIF search and pick", () => {
    const h = handlers();
    const found = h.gif_search_page!({ query: "cat" }) as {
      candidates: { id: string; previewData: string }[];
    };
    expect(found).toMatchObject({ status: "ok", provider: "giphy" });
    expect(found.candidates[0]!.previewData).toMatch(/^data:image\/gif;base64,/);
    expect(h.gif_search_page!({ ids: [found.candidates[0]!.id] })).toMatchObject({
      candidates: [{ id: found.candidates[0]!.id }],
    });
    expect(h.gif_search_page!({})).toMatchObject({ status: "error", error: "badQuery" });
    expect(h.gif_picked!({ provider: "giphy", id: found.candidates[0]!.id })).toEqual({
      status: "ok",
    });
    // An id no search returned is a quiet no-op, as on the host; only a malformed one is refused.
    expect(h.gif_picked!({ provider: "giphy", id: "nope" })).toEqual({ status: "ok" });
    expect(h.gif_picked!({ provider: "giphy", id: "no pe" })).toMatchObject({ error: "badQuery" });
    expect(h.gif_picked!({ provider: "tenor", id: "mockgif1" })).toMatchObject({
      error: "badQuery",
    });
  });

  it("answers every GIF error code the host returns, with retryAfter only when rate limited", () => {
    const gif = mockGifWorld();
    const h = handlers({ gif });
    for (const code of MOCK_GIF_ERRORS) {
      gif.error = code;
      const result = h.gif_search_page!({ query: "cat" }) as Record<string, unknown>;
      expect(result).toMatchObject({ status: "error", error: code, message: expect.any(String) });
      expect("retryAfter" in result).toBe(code === "rateLimited");
    }
    gif.error = "rateLimited";
    gif.retryAfter = 30;
    expect(h.gif_search_page!({ query: "cat" })).toMatchObject({
      retryAfter: 30,
      message: "GIPHY search is paused. Try again in 30 seconds.",
    });
  });

  it("reads the GIF provider from the settings alone, and refuses a search for another one", () => {
    const gif = mockGifWorld("?gifProvider=klipy");
    const h = handlers({ gif });
    expect(h.gif_provider_page!({})).toEqual({ status: "ok", provider: "klipy" });
    const found = h.gif_search_page!({ query: "cat", provider: "klipy" }) as {
      provider: string;
      candidates: { provider: string; url: string }[];
    };
    expect(found.provider).toBe("klipy");
    expect(found.candidates.every((c) => c.provider === "klipy")).toBe(true);
    expect(new URL(found.candidates[0]!.url).host).toMatch(/\.klipy\.com$/);
    // Settings switched the provider while the picker held the old one.
    expect(h.gif_search_page!({ query: "cat", provider: "giphy" })).toMatchObject({
      status: "error",
      error: "badQuery",
    });
    // A key error is the search's to find: the provider read never reads the key.
    gif.error = "invalidKey";
    expect(h.gif_provider_page!({})).toEqual({ status: "ok", provider: "klipy" });
    gif.error = "mediaOff";
    expect(h.gif_provider_page!({})).toMatchObject({ status: "error", error: "mediaOff" });
    gif.error = null;
    gif.enabled = false;
    expect(h.gif_provider_page!({})).toMatchObject({ status: "error", error: "noProvider" });
    expect(h.gif_search_page!({ query: "cat" })).toMatchObject({ error: "noProvider" });
  });

  it("never puts the saved key in a GIF verb result", () => {
    const worlds: MockGifWorld[] = [];
    for (const provider of ["giphy", "klipy"] as const)
      for (const enabled of [true, false])
        for (const error of [null, ...MOCK_GIF_ERRORS])
          worlds.push({ ...mockGifWorld(), provider, enabled, error, key: MOCK_GIF_KEY });
    for (const gif of worlds) {
      const h = handlers({ gif });
      const results = [
        h.gif_provider_page!({}),
        h.gif_search_page!({ query: "cat" }),
        h.gif_search_page!({ query: "cat", provider: gif.provider }),
        h.gif_search_page!({ ids: ["mockgif1"] }),
        h.gif_search_page!({}),
        h.gif_picked!({ provider: gif.provider, id: "mockgif1" }),
      ];
      for (const result of results) expect(JSON.stringify(result)).not.toContain(MOCK_GIF_KEY);
    }
  });

  it("reads #role:<id> and role:<id> as the role <id>, as the real send does", () => {
    const h = handlers();
    for (const to of ["#role:triage", "role:triage"]) {
      const sent = h.send_inbox_as_human!({ to, text: `via ${to}` }) as { messageId: number };
      const row = rollup(h).find((m) => m.id === sent.messageId);
      expect(row).toMatchObject({ toRole: "triage" });
    }
  });

  it("refuses an unknown presence status, as the real enum does", () => {
    const h = handlers();
    expect(() => h.set_human_status!({ status: "napping" })).toThrow();
    expect(h.set_human_status!({ status: "busy", note: "call" })).toMatchObject({
      status: "busy",
      note: "call",
    });
  });
});

describe("the ?agents=teams world: a second open team in a second org", () => {
  it("adds the second team's agents only in that world", () => {
    const team = agentTeamSessions("?agents=team");
    const teams = agentTeamSessions("?agents=teams");
    expect(teams.length - team.length).toBe(5);
    expect(team.some((r) => r.handle.startsWith("SV-3#"))).toBe(false);
    const second = teams.filter((r) => r.sessionId?.startsWith("sess-sv-"));
    expect(second.every((r) => r.alive && r.status === "running")).toBe(true);
    // Hooks say which are mid-turn (Working) and which finished their turn (Ready).
    const hooks = SECOND_TEAM_STATUSES.map((s) => s.status);
    expect(hooks).toContain("running");
    expect(hooks).toContain("done");
    expect(new Set(SECOND_TEAM_STATUSES.map((s) => s.tab_session_id))).toEqual(
      new Set(second.map((r) => r.sessionId)),
    );
  });

  it("discovers and loads the second org, and opens its team with its workspaces", async () => {
    const invoke = createMockBackend(resolveScenario(""), "?agents=teams");
    const orgs = (await invoke("discover_local_orgs")) as { slug: string; display_name: string }[];
    expect(orgs.find((o) => o.slug === SECOND_ORG_SLUG)?.display_name).toBe("Abacus Labs");
    expect(orgs.length).toBeGreaterThanOrEqual(3);
    const loaded = (await invoke("load_org_cmd", { slug: SECOND_ORG_SLUG })) as { slug: string };
    expect(loaded.slug).toBe(SECOND_ORG_SLUG);
    const state = JSON.parse((await invoke("load_app_state")) as string) as {
      viewer: { openedTeams: string[]; workspaces: Record<string, { id: string }[]> };
    };
    expect(state.viewer.openedTeams).toContain(SECOND_TEAM_KEY);
    expect(state.viewer.workspaces[SECOND_TEAM_KEY]?.map((w) => w.id)).toContain("SV-3");
  });

  it("opens the second team with its own active workspace and order, under the one shown CLI and split", async () => {
    const invoke = createMockBackend(resolveScenario(""), "?agents=teams");
    const { viewer } = JSON.parse((await invoke("load_app_state")) as string) as {
      viewer: {
        workspaces: Record<string, { id: string }[]>;
        activeWorkspace: Record<string, string>;
        cliChrome: { visible: boolean; splitRatio: number };
        workspaceOrderByTeam: Record<string, string[]>;
      };
    };
    const ids = viewer.workspaces[SECOND_TEAM_KEY].map((w) => w.id);
    expect(ids).toContain(viewer.activeWorkspace[SECOND_TEAM_KEY]);
    expect(viewer.cliChrome.visible).toBe(true);
    expect(viewer.cliChrome.splitRatio).toBeTypeOf("number");
    expect(viewer.workspaceOrderByTeam[SECOND_TEAM_KEY]).toEqual(ids);
  });

  it("draws the second team with its own avatar pack and the first with the built-in ones", async () => {
    const invoke = createMockBackend(resolveScenario(""), "?agents=teams");
    const first = (await invoke("avatar_packs_list_for_team", {
      teamKey: "acme/widgets:default",
    })) as { packs: unknown[]; default_pack: string | null };
    const second = (await invoke("avatar_packs_list_for_team", { teamKey: SECOND_TEAM_KEY })) as {
      packs: { id: string; faces: { ref: string; src: string }[] }[];
      default_pack: string | null;
    };
    expect(first).toMatchObject({ packs: [], default_pack: null });
    expect(second.default_pack).toBe(second.packs[0]?.id);
    expect(second.packs[0]?.faces.length).toBeGreaterThan(1);
    expect(second.packs[0]?.faces[0]?.src).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it("lists the second org once, even when the org it wraps already discovers it", async () => {
    const already = { slug: SECOND_ORG_SLUG, display_name: "Abacus Labs" };
    const h = agentTeamsOrgHandlers({
      discover_local_orgs: async () => [{ slug: "acme" }, already],
    });
    const orgs = (await h.discover_local_orgs!({})) as { slug: string }[];
    expect(orgs.map((o) => o.slug)).toEqual(["acme", SECOND_ORG_SLUG]);
  });

  it("leaves the ?agents=team world with one org of its own", async () => {
    const invoke = createMockBackend(resolveScenario(""), "?agents=team");
    const orgs = (await invoke("discover_local_orgs")) as { slug: string }[];
    expect(orgs.some((o) => o.slug === SECOND_ORG_SLUG)).toBe(false);
  });
});

describe("the team worlds' subagents", () => {
  it("report running subagents through the host's activity snapshot, per world", () => {
    const one = agentTeamActivitySnapshots("?agents=team");
    expect(one.map((a) => [a.session, a.subagentsOpen])).toEqual([["sess-login-lead", 2]]);
    const two = agentTeamActivitySnapshots("?agents=teams");
    expect(two.map((a) => [a.session, a.state, a.subagentsOpen])).toEqual([
      ["sess-login-lead", "working", 2],
      ["sess-sv-lead", "working", 3],
      ["sess-sv-review", "idle", 1],
    ]);
    // Each is a session the world runs, observed, so its agent is never Ready while they run.
    const sessions = new Set(agentTeamSessions("?agents=teams").map((r) => r.sessionId));
    for (const a of two) {
      expect(sessions.has(a.session)).toBe(true);
      expect(a.observed).toBe(true);
    }
  });
});

describe("agent team mock: the headless fixture", () => {
  it("adds one running headless run only when asked for", () => {
    const handles = (search: string) => agentTeamSessions(search).map((r) => r.handle);
    expect(handles("?agents=team")).not.toContain(HEADLESS_HANDLE);
    const run = agentTeamSessions("?agents=team&headless=1").find(
      (r) => r.handle === HEADLESS_HANDLE,
    );
    expect(run).toMatchObject({ kind: "headless", alive: true, status: "running" });
  });
});

describe("list_role_chat (?handoff=1)", () => {
  const search = "?agents=team&handoff=1";
  const h = () =>
    handlers({ sessions: agentTeamSessions(search), extraRows: roleChatInboxRows(search) });
  type Dto = {
    sessions: {
      sessionId: string;
      handle: string;
      startedAtMs: number;
      endedAtMs: number | null;
    }[];
    messages: { id: number; createdAtMs: number }[];
  };

  it("answers the whole chain, oldest first, from any of its sessions", () => {
    for (const asked of ["sess-relay-1", "sess-relay-2", RELAY_LIVE_SESSION]) {
      const dto = h().list_role_chat!({ sessionId: asked }) as Dto;
      expect(dto.sessions.map((s) => s.sessionId)).toEqual([
        "sess-relay-1",
        "sess-relay-2",
        "sess-relay-3",
      ]);
      // Each ended session ends when the next starts; the running one has no end.
      expect(dto.sessions[0]!.endedAtMs).toBe(dto.sessions[1]!.startedAtMs);
      expect(dto.sessions[1]!.endedAtMs).toBe(dto.sessions[2]!.startedAtMs);
      expect(dto.sessions[2]!.endedAtMs).toBeNull();
      expect(dto.messages.map((m) => m.id)).toEqual([950, 951, 952, 953, 954, 955]);
    }
  });

  it("answers nothing for an unknown session and no relay without the flag", () => {
    expect(h().list_role_chat!({ sessionId: "nope" })).toEqual({ sessions: [], messages: [] });
    expect(agentTeamSessions("?agents=team").some((s) => s.sessionId === "sess-relay-1")).toBe(
      false,
    );
  });
});
