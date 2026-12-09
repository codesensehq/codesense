// SPDX-License-Identifier: MIT
import { MOCK_ORG_SLUG, MOCK_TEAM_NAME, MOCK_USER, TEAM_CONTENT_PATH } from "../fixtures";
import { NotMockedError, type HandlerRegistry } from "../mock-router";
import type { NeedsYouRow } from "./needs-you";
import type { AskUserRequest } from "@/shared/lib/managed-session";
import type { Org, OrgSummary } from "@/shared/types/domain";
import type { LoadedOrg } from "@/shared/types/registry";
import type { Workspace } from "@/shared/stores/viewer-store";
import type {
  ActivitySnapshot,
  AgentSessionRow,
  AvatarPacksView,
  ConversationMessage,
  GifProvider,
  HumanStatusView,
  InboxConversationSummary,
  InboxDelivery,
  InboxMediaAttachment,
  SessionListRow,
} from "@/tauri/commands";

/**
 * The `?agents=team` world: a team at work across several workspaces, so the bottom-workspace
 * Agents list and the tray show every shape they draw. A Manager the team designed (in the
 * team content folder, beside two plain shells) launched the login story's lead, who launched three workers
 * there (one parked on a question); a second story has its own lead and one worker waiting on
 * an approval, beside a tab where someone started `claude` by hand (no launch record, only its
 * hooks say an agent runs there), a `claude` reattached from before the app started and a
 * `codex` (without an observer: only their running processes say so) and a reviewer the login lead launched into that workspace; the scratch folder holds only a shell; and one agent runs in
 * the background with no tab. `?agents=team&manager=none` leaves the Manager out.
 */
export function isAgentTeamWorld(search: string): boolean {
  const agents = new URLSearchParams(search).get("agents");
  return agents === "team" || agents === "teams";
}

/**
 * The `?agents=teams` world: the `?agents=team` world plus a second open team in a second org
 * (Abacus Labs › riverside), so the Agents pane lists two teams as it does for a person who
 * works in more than one. The second team has a story workspace (SV-3) and its content folder,
 * with five agents across them: some working, some ready.
 */
export function isAgentTeamsWorld(search: string): boolean {
  return new URLSearchParams(search).get("agents") === "teams";
}

export const SECOND_ORG_SLUG = "abacus/labs";
export const SECOND_ORG_NAME = "Abacus Labs";
export const SECOND_TEAM_NAME = "riverside";
export const SECOND_TEAM_KEY = `${SECOND_ORG_SLUG}:${SECOND_TEAM_NAME}`;
const SECOND_ORG_ROOT = `/mock/users/${MOCK_USER.userId}/orgs/${SECOND_ORG_SLUG}`;
export const SECOND_TEAM_CONTENT_PATH = `${SECOND_ORG_ROOT}/${SECOND_TEAM_NAME}/content`;
const SECOND_STORY_DIR = `${SECOND_TEAM_CONTENT_PATH}/worktrees/SV-3`;
const SECOND_CONTENT_WS = `generic:${SECOND_TEAM_CONTENT_PATH}`;

export const secondOrg: Org = {
  slug: SECOND_ORG_SLUG,
  display_name: SECOND_ORG_NAME,
  created_at: "2026-01-01T00:00:00Z",
  remote_url: "https://github.com/abacus/labs.git",
  config_flags: {},
  people: [],
  teams: [{ name: SECOND_TEAM_NAME, source_repos: [] }],
  org_root: SECOND_ORG_ROOT,
};

const secondOrgSummary: OrgSummary = {
  slug: SECOND_ORG_SLUG,
  display_name: SECOND_ORG_NAME,
  has_remote: true,
  remote_url: secondOrg.remote_url,
  org_root: SECOND_ORG_ROOT,
};

/** The second team's workspaces, as persisted viewer state holds them. */
export const SECOND_TEAM_WORKSPACES = [
  { id: SECOND_CONTENT_WS, kind: "generic", cwd: SECOND_TEAM_CONTENT_PATH, status: "ready" },
  {
    id: "SV-3",
    kind: "story",
    cwd: SECOND_STORY_DIR,
    status: "ready",
    storyId: "SV-3",
    storyTitle: "Agent navigation redesign",
    storyStatus: "in-progress",
    storyFilePath: `${SECOND_TEAM_CONTENT_PATH}/stories/SV-3.md`,
  },
] satisfies Workspace[];

/** The second team's tabs, in tab order per workspace. */
export const SECOND_TEAM_TABS: readonly AgentTeamTab[] = [
  {
    workspaceId: SECOND_CONTENT_WS,
    kind: "generic",
    dir: SECOND_TEAM_CONTENT_PATH,
    session: "sess-sv-handbook",
    name: "Handbook editor",
  },
  {
    workspaceId: SECOND_CONTENT_WS,
    kind: "generic",
    dir: SECOND_TEAM_CONTENT_PATH,
    session: "sess-sv-groom",
    name: "Backlog groomer",
  },
  {
    workspaceId: "SV-3",
    kind: "story",
    dir: SECOND_STORY_DIR,
    session: "sess-sv-lead",
    name: "Navigation lead",
  },
  {
    workspaceId: "SV-3",
    kind: "story",
    dir: SECOND_STORY_DIR,
    session: "sess-sv-mockups",
    name: "Pane mockups",
  },
  {
    workspaceId: "SV-3",
    kind: "story",
    dir: SECOND_STORY_DIR,
    session: "sess-sv-review",
    name: "Design review",
  },
];

/** The hooks the second team's agents last sent, delivered as the real `terminal-status-update`:
 *  three are mid-turn (Working), two finished their turn (Ready). */
export const SECOND_TEAM_STATUSES = [
  { tab_session_id: "sess-sv-handbook", status: "running", hook_event: "PreToolUse" },
  { tab_session_id: "sess-sv-lead", status: "running", hook_event: "PreToolUse" },
  { tab_session_id: "sess-sv-mockups", status: "running", hook_event: "PreToolUse" },
  { tab_session_id: "sess-sv-groom", status: "done", hook_event: "Stop" },
  { tab_session_id: "sess-sv-review", status: "done", hook_event: "Stop" },
] as const;

/** Agents in the team worlds whose subagents run now, as their host's activity snapshot counts
 *  them: the login lead works with two; in the second team the navigation lead works with three,
 *  and the design reviewer's own turn has ended while one subagent still runs (so it is not Ready). */
export const AGENT_TEAM_SUBAGENTS: readonly {
  session: string;
  state: "working" | "idle";
  subagents: number;
  secondTeam?: true;
}[] = [
  { session: "sess-login-lead", state: "working", subagents: 2 },
  { session: "sess-sv-lead", state: "working", subagents: 3, secondTeam: true },
  { session: "sess-sv-review", state: "idle", subagents: 1, secondTeam: true },
];

/** Agents the host observes with no subagents running: a tab with an observed agent offers its
 *  inbox, as the real host's snapshot says there is an agent to write to. */
const AGENT_TEAM_OBSERVED: readonly { session: string; state: "working" | "idle" }[] = [
  { session: "sess-login-repro", state: "working" },
  { session: "sess-manager", state: "idle" },
];

/** The host's activity snapshots for {@link AGENT_TEAM_SUBAGENTS} the world holds, as
 *  `terminal_activity_snapshot` answers them. */
export function agentTeamActivitySnapshots(search: string): ActivitySnapshot[] {
  const secondTeam = isAgentTeamsWorld(search);
  return AGENT_TEAM_SUBAGENTS.filter((a) => secondTeam || !a.secondTeam).map(activitySnapshot);
}

/** Every activity snapshot the team world's host holds: the subagent ones, and the agents it
 *  observes with none running. */
export function agentTeamHostSnapshots(search: string): ActivitySnapshot[] {
  const observed = [
    ...AGENT_TEAM_OBSERVED,
    ...teamWorkers(search).map((w) => ({ session: w.session, state: "working" as const })),
  ];
  return [
    ...agentTeamActivitySnapshots(search),
    ...observed.map((a) => activitySnapshot({ ...a, subagents: 0 })),
  ];
}

function activitySnapshot(a: { session: string; state: "working" | "idle"; subagents: number }) {
  return {
    session: a.session,
    identity: {
      hostBootId: "mock-boot",
      sessionIncarnation: `${a.session}-1`,
      invocationId: `${a.session}-claude`,
    },
    revision: 1,
    turnGeneration: 1,
    provider: "claude",
    state: a.state,
    observed: true,
    limited: false,
    toolOpen: a.state === "working",
    activityAgeMs: 4_000,
    subagentsOpen: a.subagents,
    exit: null,
    asks: [],
  } satisfies ActivitySnapshot;
}

function secondTeamRows(): AgentSessionRow[] {
  const lead = "SV-3#lead";
  return [
    row(`${SECOND_TEAM_CONTENT_PATH}#handbook`, "sess-sv-handbook", 52, {
      displayName: "Handbook editor",
      agentRevision: "builtin/claude@13",
      startedWith: "Fold the review notes into the team handbook.",
    }),
    row(`${SECOND_TEAM_CONTENT_PATH}#groom`, "sess-sv-groom", 33, {
      displayName: "Backlog groomer",
      agentRevision: "builtin/codex@13",
    }),
    row(lead, "sess-sv-lead", 47, {
      displayName: "Navigation lead",
      agentRevision: "builtin/claude@13",
      story: "SV-3",
      startedWith: "Own SV-3: mockups, review captures, then the pane.",
    }),
    row("SV-3#mockups", "sess-sv-mockups", 21, {
      displayName: "Pane mockups",
      agentRevision: "builtin/claude@13",
      launchedBy: lead,
      story: "SV-3",
      startedWith: "Draw the two-team Agents pane at 280px and 360px.",
    }),
    row("SV-3#review", "sess-sv-review", 12, {
      displayName: "Design review",
      agentRevision: "builtin/claude@13",
      launchedBy: lead,
      story: "SV-3",
    }),
  ];
}

/** The second team's own avatar pack: a few plain faces, so its agents draw unlike the first
 *  team's (which has no packs on disk and draws the built-in ones). */
const SECOND_TEAM_PACK_ID = "riverside-crew";
const SECOND_TEAM_FACE_COLORS = ["#2f7d6d", "#b5562e", "#4b5fb8", "#9a3f8c", "#c29a1e"];
const secondTeamFaceSrc = (color: string) =>
  `data:image/svg+xml;base64,${btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/><circle cx="11" cy="13" r="2.5" fill="#fff"/><circle cx="21" cy="13" r="2.5" fill="#fff"/><path d="M10 21q6 5 12 0" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/></svg>`,
  )}`;
export const SECOND_TEAM_AVATARS: AvatarPacksView = {
  packs: [
    {
      id: SECOND_TEAM_PACK_ID,
      name: "Riverside crew",
      scope: "team",
      faces: SECOND_TEAM_FACE_COLORS.map((color, i) => ({
        id: `face-${i + 1}`,
        ref: `${SECOND_TEAM_PACK_ID}:face-${i + 1}`,
        label: null,
        src: secondTeamFaceSrc(color),
      })),
    },
  ],
  default_pack: SECOND_TEAM_PACK_ID,
  agent_avatars: {},
  warnings: [],
};

/** The second org is discoverable and loads by slug, and the second team lists its own avatar
 *  pack; every other slug and team is answered as before. */
export function agentTeamsOrgHandlers(prior: HandlerRegistry): HandlerRegistry {
  const discover = prior.discover_local_orgs;
  const load = prior.load_org_cmd;
  const avatars = prior.avatar_packs_list_for_team;
  return {
    discover_local_orgs: async (args) => {
      const found = ((await discover?.(args)) ?? []) as OrgSummary[];
      return found.some((o) => o.slug === SECOND_ORG_SLUG) ? found : [...found, secondOrgSummary];
    },
    load_org_cmd: (args) =>
      String(args.slug) === SECOND_ORG_SLUG
        ? ({
            slug: SECOND_ORG_SLUG,
            root: SECOND_ORG_ROOT,
            org: secondOrg,
            partial: { org_yml: null, people_yml: null, teams_yml: null },
            file_errors: [],
          } satisfies LoadedOrg)
        : load?.(args),
    avatar_packs_list_for_team: (args) =>
      String(args.teamKey) === SECOND_TEAM_KEY ? SECOND_TEAM_AVATARS : avatars?.(args),
  };
}

export const TEAM_KEY = `${MOCK_ORG_SLUG}:${MOCK_TEAM_NAME}`;

/** `?worker=1` adds a worker the team launched, so its handle is a team worker's (`_worker/…`),
 *  the one shape an agent tile key names: its tab is in the login story's workspace. `?worker=2`
 *  to `4` add more such workers after it, for worlds that tile several agents. */
function teamWorkers(search: string): readonly (typeof WORKERS)[number][] {
  const count = Number(new URLSearchParams(search).get("worker") ?? 0);
  return WORKERS.slice(0, Number.isInteger(count) ? Math.max(0, count) : 0);
}
const hasTeamWorker = (search: string): boolean => teamWorkers(search).length > 0;
const workerHandle = (name: string) => `_worker/${MOCK_ORG_SLUG}/${MOCK_TEAM_NAME}/${name}`;
const WORKERS = [
  { name: "scout", session: "sess-team-scout", displayName: "Scout" },
  { name: "lark", session: "sess-team-lark", displayName: "Lark" },
  { name: "wren", session: "sess-team-wren", displayName: "Wren" },
  { name: "finch", session: "sess-team-finch", displayName: "Finch" },
] as const;
const WORKER_HANDLE = workerHandle(WORKERS[0].name);
/** The workspace room the workers chat in, the login story's. */
const WORKER_ROOM = "story:BUG-142";
const MANAGER_HANDLE = `${TEAM_CONTENT_PATH}#manager`;
const MINUTE = 60_000;

/** The team's two story files, as a chat's story sheet reads them. */
const AGENT_TEAM_STORY_FILES: Readonly<Record<string, string>> = {
  [`${TEAM_CONTENT_PATH}/stories/BUG-142.md`]: [
    "# Fix login timeout",
    "",
    "Sessions on staging expire after 15 minutes idle, well before the 60 minute TTL.",
    "",
    "## Acceptance criteria",
    "",
    "1. An idle session survives 60 minutes on staging.",
    "2. A refresh-token retry recovers a session that hit the expired-token path.",
    "3. The repro (`pnpm e2e login --idle 900 --env staging`) passes.",
    "",
    "## Notes",
    "",
    "The retry fix is in review; staging verification waits on the TTL decision.",
    "",
  ].join("\n"),
  [`${TEAM_CONTENT_PATH}/stories/BUG-151.md`]: [
    "# Missing notifications",
    "",
    "Digest notifications stopped on Sep 30.",
    "",
    "## Acceptance criteria",
    "",
    "1. The digest job sends again for every subscribed person.",
    "2. A failed send is retried and logged.",
    "",
  ].join("\n"),
};

/** The team world reads its story files; every other path is answered as before. */
export function agentTeamStoryFileHandlers(prior: HandlerRegistry): HandlerRegistry {
  return {
    read_file: (args) => {
      const text = AGENT_TEAM_STORY_FILES[String(args.path ?? "")];
      if (text != null) return text;
      if (prior.read_file) return prior.read_file(args);
      throw new NotMockedError(`read_file ${String(args.path ?? "")}`);
    },
  };
}

/** The story workspaces the team's agents work in, as persisted viewer state holds them. */
export const AGENT_TEAM_STORY_WORKSPACES = [
  {
    id: "BUG-142",
    kind: "story",
    cwd: `${TEAM_CONTENT_PATH}/worktrees/BUG-142`,
    status: "ready",
    storyId: "BUG-142",
    storyTitle: "Fix login timeout",
    storyStatus: "in-progress",
    storyFilePath: `${TEAM_CONTENT_PATH}/stories/BUG-142.md`,
  },
  {
    id: "BUG-151",
    kind: "story",
    cwd: `${TEAM_CONTENT_PATH}/worktrees/BUG-151`,
    status: "ready",
    storyId: "BUG-151",
    storyTitle: "Missing notifications",
    storyStatus: "ready-for-dev",
    storyFilePath: `${TEAM_CONTENT_PATH}/stories/BUG-151.md`,
  },
];

/** `?ctx=1` adds three workspaces on context-repo worktrees, as a coordinator's are: each
 *  worktree's folder ends in `<team>/content`, so only its worktree name tells them apart. */
const hasContextWorktrees = (search: string): boolean =>
  new URLSearchParams(search).get("ctx") === "1";
const CONTEXT_WORKTREES = ["alpha-ctx", "beta-ctx", "gamma-ctx"].map((name, n) => ({
  id: `cw_${name.replace("-", "_")}`,
  name,
  dir: `/mock/users/${MOCK_USER.userId}/context-worktrees/${MOCK_ORG_SLUG}/${MOCK_TEAM_NAME}/${name}/${MOCK_TEAM_NAME}/content`,
  session: `sess-ctx-${n}`,
  coordinator: `${name.replace("-ctx", "")}-coordinator`,
}));

/** The team world's context-worktree workspaces, for `?ctx=1`, as persisted viewer state holds
 *  them. */
export function agentTeamContextWorkspaces(search: string) {
  return hasContextWorktrees(search)
    ? CONTEXT_WORKTREES.map((w) => ({
        id: w.id,
        kind: "context",
        cwd: w.dir,
        status: "ready",
        contextWorktreeId: w.id,
        contextWorktreeName: w.name,
        contextWorktreeBranch: `cs/${MOCK_TEAM_NAME}/${w.name}`,
      }))
    : [];
}

/** One terminal tab the host already runs for the team world: an agent or a plain shell. */
export interface AgentTeamTab {
  /** The workspace record it sits in (`generic:<dir>`, a story id or a context worktree id). */
  workspaceId: string;
  kind: "generic" | "story" | "context";
  dir: string;
  session: string;
  name: string;
}

const STORY_DIR = (id: string) => `${TEAM_CONTENT_PATH}/worktrees/${id}`;

/** The tabs the team world's host holds, in tab order per workspace. The content folder's own
 *  shells are seeded by the plain terminal demo, so only the Manager joins them here. */
export function agentTeamTabs(search: string): AgentTeamTab[] {
  const withManager = new URLSearchParams(search).get("manager") !== "none";
  const story = (id: string, session: string, name: string): AgentTeamTab => ({
    workspaceId: id,
    kind: "story",
    dir: STORY_DIR(id),
    session,
    name,
  });
  return [
    ...(withManager
      ? [
          {
            workspaceId: `generic:${TEAM_CONTENT_PATH}`,
            kind: "generic" as const,
            dir: TEAM_CONTENT_PATH,
            session: "sess-manager",
            name: "Manager",
          },
        ]
      : []),
    story("BUG-142", "sess-login-lead", "Login timeout lead"),
    story("BUG-142", "sess-login-repro", "Reproduce timeout"),
    story("BUG-142", "sess-login-dev", "Implement retry fix"),
    story("BUG-142", "sess-login-qa", "Verify on staging"),
    story("BUG-142", "sess-login-shell", "zsh"),
    story("BUG-151", "sess-notify-lead", "Notifications triage"),
    story("BUG-151", "sess-notify-spec", "Draft the fix spec"),
    story("BUG-151", "sess-login-crosscheck", "Cross-check token refresh"),
    story("BUG-151", HAND_STARTED_SESSION, "remote codesensemcp"),
    story("BUG-151", REATTACHED_CLAUDE_SESSION, "token audit"),
    story("BUG-151", HAND_CODEX_SESSION, "codex review"),
    ...teamWorkers(search).map((w) => story("BUG-142", w.session, w.displayName)),
    ...(hasRoleHandoff(search) ? [story("BUG-142", RELAY_LIVE_SESSION, "Sprint lead")] : []),
    ...(hasContextWorktrees(search)
      ? CONTEXT_WORKTREES.map((w) => ({
          workspaceId: w.id,
          kind: "context" as const,
          dir: w.dir,
          session: w.session,
          name: w.coordinator,
        }))
      : []),
  ];
}

/** A running agent the host holds with no tab: it was started in the background and named no
 *  workspace, so showing it places its tab wherever the click puts it. */
export const TABLESS_AGENT_SESSION = "sess-docs-sweep";

/** The tab where a person typed `claude` themselves: the roster has no row for it. */
export const HAND_STARTED_SESSION = "sess-notify-hand";

/** A `claude` started by hand before this app launched: its session reattached, and the hook
 *  that established it fired long ago, so only its running process says an agent runs there. */
export const REATTACHED_CLAUDE_SESSION = "sess-notify-reattached";

/** A `codex` typed into a tab: Without a CodeSense observer, only its running process says so. */
export const HAND_CODEX_SESSION = "sess-notify-codex";

/** The agent CLI running under each team-world tab's shell, as the process probe finds it. */
export const AGENT_TEAM_PROCESSES: Readonly<Record<string, string>> = {
  [HAND_STARTED_SESSION]: "claude",
  [REATTACHED_CLAUDE_SESSION]: "claude",
  [HAND_CODEX_SESSION]: "codex",
};

/**
 * The tabs of the team world that were launched as agents: every agent tab but a shell and the
 * three where an agent was typed by hand or reattached. Each carries the "opened as agent" mark,
 * as a first launch would set it, so the world opens them on their chat.
 */
export function launchedAgentSessions(search: string): string[] {
  const notLaunched = new Set([
    "sess-login-shell",
    HAND_STARTED_SESSION,
    REATTACHED_CLAUDE_SESSION,
    HAND_CODEX_SESSION,
  ]);
  return agentTeamTabs(search)
    .map((tab) => tab.session)
    .filter((session) => !notLaunched.has(session));
}

/** The hook the hand-started Claude sends, delivered as the real `terminal-status-update`. */
export const HAND_STARTED_STATUS = {
  tab_session_id: HAND_STARTED_SESSION,
  status: "running",
  hook_event: "PreToolUse",
};

function row(
  handle: string,
  sessionId: string,
  minutesAgo: number,
  extra: Partial<AgentSessionRow> = {},
): AgentSessionRow {
  return {
    handle,
    sessionId,
    kind: "dashboard-launched",
    alive: true,
    status: "running",
    backgrounded: false,
    startedWith: null,
    startedAtMs: Date.now() - minutesAgo * MINUTE,
    launcher: "virtual://agents",
    agentRevision: null,
    lastOutputMs: null,
    ...extra,
  };
}

export function agentTeamSessions(search: string): AgentSessionRow[] {
  const params = new URLSearchParams(search);
  // `ended=crosscheck` (a handle, or its part after `#`) shows that session as exited.
  const ended = params.get("ended");
  return [
    ...agentTeamRows(params.get("manager") !== "none"),
    ...(isAgentTeamsWorld(search) ? secondTeamRows() : []),
    // `headless=1` adds a headless run: it has no tab, so it must offer no chat.
    ...(params.get("headless") === "1" ? [headlessRow()] : []),
    ...teamWorkers(search).map(workerRow),
    ...(hasRoleHandoff(search) ? relayRows() : []),
    ...(hasContextWorktrees(search)
      ? CONTEXT_WORKTREES.map((w) =>
          row(workerHandle(w.coordinator), w.session, 30, {
            displayName: w.coordinator,
            agentRevision: "builtin/claude@13",
          }),
        )
      : []),
  ].map((r) =>
    ended && (r.handle === ended || r.handle.endsWith(`#${ended}`)) ? { ...r, alive: false } : r,
  );
}

function workerRow(worker: (typeof WORKERS)[number]): AgentSessionRow {
  return row(workerHandle(worker.name), worker.session, 12, {
    displayName: worker.displayName,
    chatWorkspaceId: WORKER_ROOM,
    agentRevision: "builtin/claude@13",
    startedWith: "Map every caller of the token refresh.",
  });
}

/** The worker's thread with the person, for `?worker=1`. */
export function workerInboxRows(search: string): MockInboxRow[] {
  if (!hasTeamWorker(search)) return [];
  const at = (minutesAgo: number) => Date.now() - minutesAgo * MINUTE;
  const base = { inReplyTo: null, unread: false };
  return [
    {
      ...base,
      messageId: 901,
      from: "human",
      fromName: "human",
      to: WORKER_HANDLE,
      toName: "Scout",
      text: "Map every caller of the token refresh, then tell me which ones retry.",
      createdAtMs: at(11),
    },
    {
      ...base,
      messageId: 902,
      from: WORKER_HANDLE,
      fromName: "Scout",
      to: "human",
      toName: "human",
      text: "Four callers so far; only the session keeper retries.",
      createdAtMs: at(4),
    },
  ];
}

/** `?handoff=1` adds a role that handed off twice: one saved agent's three sessions, each
 *  launched by the one before (session 1 yesterday, session 2 this morning, both ended; session 3
 *  running), with mail in each, so `list_role_chat` answers one chat with two session dividers.
 *  Only the running session has a tab, in the login story's workspace. */
const hasRoleHandoff = (search: string): boolean =>
  new URLSearchParams(search).get("handoff") === "1";
const RELAY = [
  { name: "relay-1", session: "sess-relay-1", startedMinutesAgo: 26 * 60, alive: false },
  { name: "relay-2", session: "sess-relay-2", startedMinutesAgo: 4 * 60, alive: false },
  { name: "relay-3", session: "sess-relay-3", startedMinutesAgo: 60, alive: true },
] as const;
/** The running session of the `?handoff=1` role. */
export const RELAY_LIVE_SESSION = RELAY[2].session;
const relayHandle = (i: number) => workerHandle(RELAY[i]!.name);

function relayRows(): AgentSessionRow[] {
  return RELAY.map((r, i) =>
    row(relayHandle(i), r.session, r.startedMinutesAgo, {
      displayName: "Sprint lead",
      chatWorkspaceId: WORKER_ROOM,
      // Any revision of the saved agent continues its role.
      agentRevision: i === 2 ? "acme/backend/sprint-lead@3" : "acme/backend/sprint-lead@2",
      launchedBy: i === 0 ? null : relayHandle(i - 1),
      alive: r.alive,
      status: r.alive ? "running" : "done",
    }),
  );
}

/** Two messages in each `?handoff=1` session, half an hour after it started. */
export function roleChatInboxRows(search: string): MockInboxRow[] {
  if (!hasRoleHandoff(search)) return [];
  const at = (minutesAgo: number) => Date.now() - minutesAgo * MINUTE;
  const base = { inReplyTo: null, unread: false };
  return RELAY.flatMap((r, i) => [
    {
      ...base,
      messageId: 950 + i * 2,
      from: "human",
      fromName: "human",
      to: relayHandle(i),
      toName: "Sprint lead",
      text: `Session ${i + 1}: where does the sprint stand?`,
      createdAtMs: at(r.startedMinutesAgo - 20),
    },
    {
      ...base,
      messageId: 951 + i * 2,
      from: relayHandle(i),
      fromName: "Sprint lead",
      to: "human",
      toName: "human",
      text: `Session ${i + 1}: two stories in review, one in dev.`,
      createdAtMs: at(r.startedMinutesAgo - 30),
    },
  ]);
}

/** `?rolemail=1` adds mail with the running reviewer, the holder of the `reviewer` role: a note
 *  it wrote to the person, and what the person sent to the role. */
export function roleHolderInboxRows(search: string): MockInboxRow[] {
  if (new URLSearchParams(search).get("rolemail") !== "1") return [];
  const at = (minutesAgo: number) => Date.now() - minutesAgo * MINUTE;
  return [
    {
      messageId: 960,
      from: "BUG-142#crosscheck",
      fromName: "Cross-check token refresh",
      to: "human",
      toName: "human",
      text: "The digest job hits the same expired-token path.",
      createdAtMs: at(12),
      inReplyTo: null,
      unread: true,
    },
    {
      messageId: 961,
      from: "human",
      fromName: "human",
      to: "reviewer",
      toName: "reviewer",
      text: "Please review the retry fix when it lands.",
      createdAtMs: at(5),
      inReplyTo: null,
      unread: false,
      delivery: queued(),
    },
  ];
}

/** A headless run in the login lead's workspace: running, but with no tab to hold a chat. */
export const HEADLESS_HANDLE = "BUG-142#nightly";

function headlessRow(): AgentSessionRow {
  return row(HEADLESS_HANDLE, "sess-login-headless", 5, {
    displayName: "Nightly sweep",
    kind: "headless",
    agentRevision: "builtin/claude@13",
    launchedBy: "BUG-142#lead",
    story: "BUG-142",
  });
}

function agentTeamRows(withManager: boolean): AgentSessionRow[] {
  const lead = "BUG-142#lead";
  const notifyLead = "BUG-151#triage";
  return [
    ...(withManager
      ? [
          row(MANAGER_HANDLE, "sess-manager", 96, {
            displayName: "Manager",
            agentRevision: "builtin/claude@13",
          }),
        ]
      : []),
    row(lead, "sess-login-lead", 41, {
      displayName: "Login timeout lead",
      agentRevision: "builtin/claude@13",
      launchedBy: withManager ? MANAGER_HANDLE : null,
      story: "BUG-142",
      startedWith: "Own BUG-142 end to end: reproduce, fix, verify.",
    }),
    row("BUG-142#repro", "sess-login-repro", 38, {
      displayName: "Reproduce timeout",
      agentRevision: "builtin/claude@13",
      launchedBy: lead,
      story: "BUG-142",
      startedWith: "Reproduce the refresh timeout against a throttled backend.",
    }),
    row("BUG-142#dev", "sess-login-dev", 27, {
      displayName: "Implement retry fix",
      agentRevision: "builtin/codex@13",
      launchedBy: lead,
      story: "BUG-142",
      startedWith: "Retry the refresh with a fresh deadline.",
    }),
    row("BUG-142#qa", "sess-login-qa", 9, {
      displayName: "Verify on staging",
      agentRevision: "builtin/claude@13",
      launchedBy: lead,
      story: "BUG-142",
    }),
    // The login lead reaches into the notifications workspace: its worker there nests under it.
    row("BUG-142#crosscheck", "sess-login-crosscheck", 14, {
      displayName: "Cross-check token refresh",
      agentRevision: "acme/backend/reviewer@1",
      launchedBy: lead,
      story: "BUG-151",
      role: "reviewer",
      startedWith: "Check whether the digest job hits the same expired-token path.",
    }),
    row(notifyLead, "sess-notify-lead", 18, {
      displayName: "Notifications triage",
      agentRevision: "acme/backend/triage@3",
      story: "BUG-151",
      startedWith: "Find why digest notifications stopped on Sep 30.",
    }),
    row("BUG-151#spec", "sess-notify-spec", 6, {
      displayName: "Draft the fix spec",
      agentRevision: "builtin/claude@13",
      launchedBy: notifyLead,
      story: "BUG-151",
      status: "paused",
    }),
    row(`${TEAM_KEY}::docs-sweep`, TABLESS_AGENT_SESSION, 3, {
      displayName: "Docs link sweep",
      agentRevision: "acme/backend/triage@3",
      backgrounded: true,
      startedWith: "Check every docs link and file the broken ones.",
    }),
  ];
}

/** The question the staging verifier is parked on, delivered as the real `mcp:ask-user`. */
export const AGENT_TEAM_ASK: AskUserRequest = {
  correlationId: "mock-ask-qa",
  sessionId: "sess-login-qa",
  question: "Staging still has the old token TTL. Should I bump it to match production first?",
};

/** The team world's needs-you items, as the host derives them from its agents: the staging
 *  verifier's parked question and the spec writer waiting on an approval. */
export function agentTeamNeedsYouRows(): NeedsYouRow[] {
  const [org, team] = TEAM_KEY.split(":") as [string, string];
  return [
    {
      id: `agent:${AGENT_TEAM_ASK.sessionId}:question`,
      kind: "question",
      session: AGENT_TEAM_ASK.sessionId,
      org,
      team,
      workItem: "BUG-142",
      question: AGENT_TEAM_ASK.question,
    },
    {
      id: "agent:sess-notify-spec:permission",
      kind: "permission",
      session: "sess-notify-spec",
      org,
      team,
      workItem: "BUG-151",
    },
  ];
}

/** One row of the team world's inbox, as the store keeps it. */
export interface MockInboxRow {
  messageId: number;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  text: string;
  createdAtMs: number;
  inReplyTo: number | null;
  unread: boolean;
  /** Set for a message sent to a role inbox: where it stands. */
  delivery?: InboxDelivery;
  archivedAtMs?: number | null;
  contentType?: "plain" | "markdown" | "html" | null;
  /** The sender's one-line list preview. */
  summary?: string | null;
  /** What it asks of the human; `update` when unset (SW-AGR-18). */
  kind?: "needs-you" | "update";
  attachments?: InboxMediaAttachment[];
  /** Where replies go instead of to the sender: a handle, or `role:<id>` for a role queue. */
  replyTo?: string | null;
}

/** The person's `media` as the real send stores it (pending until fetched), an error message
 *  for media the host refuses, or null for none. */
function humanMedia(v: unknown): InboxMediaAttachment | string | null {
  if (v === undefined || v === null) return null;
  const m = v as Record<string, unknown>;
  if (typeof m.path === "string") return "Not sent: media from the person must be a url.";
  if (typeof m.url !== "string" || typeof m.alt !== "string" || !m.alt.trim()) {
    return "Not sent: media needs a url and an alt.";
  }
  let host: string;
  try {
    host = new URL(m.url).host;
  } catch {
    return "Not sent: media needs a url and an alt.";
  }
  return {
    kind: "image",
    alt: m.alt,
    sourceUrl: m.url,
    sourceHost: host,
    state: "pending",
    ...(m.provider === "giphy" || m.provider === "klipy" ? { provider: m.provider } : {}),
    ...(typeof m.providerId === "string" ? { providerId: m.providerId } : {}),
  };
}

/** The mock GIF search's candidates from `provider`: a few GIFs, each with a 1×1 still. */
const MOCK_GIF_STILL =
  "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
const MOCK_GIF_HOSTS = { giphy: "media.giphy.com", klipy: "static.klipy.com" } as const;
const mockGifs = (provider: GifProvider) =>
  ["cat", "wave", "thumbs up", "party"].map((title, i) => ({
    provider,
    id: `mockgif${i + 1}`,
    title: `A ${title}`,
    url: `https://${MOCK_GIF_HOSTS[provider]}/media/mockgif${i + 1}/giphy.gif`,
    previewUrl: `https://${MOCK_GIF_HOSTS[provider]}/media/mockgif${i + 1}/giphy_s.gif`,
    width: 480,
    height: 270,
    autoLoads: true,
    previewData: MOCK_GIF_STILL,
  }));

/** Every error code the Inbox pane's GIF verbs return, as the host names them. */
export const MOCK_GIF_ERRORS = [
  "noProvider",
  "keychainUnavailable",
  "invalidKey",
  "rateLimited",
  "providerUnavailable",
  "badQuery",
  "mediaOff",
] as const;
export type MockGifError = (typeof MOCK_GIF_ERRORS)[number];

/** A stand-in for the saved key. It is never in a verb result, as the host's isn't. */
export const MOCK_GIF_KEY = "mock-gif-key-7c1e93b0";

/**
 * The mock world's GIF settings: the active provider, search On or Off, and an error each search
 * returns (`mediaOff` stands for the team's remote media Off, which `gifProvider` reports too).
 * A test changes it in place; `?gifProvider=klipy`, `?gifSearch=off` and `?gifError=<code>`
 * set it for a mock world.
 */
export interface MockGifWorld {
  provider: GifProvider;
  enabled: boolean;
  error: MockGifError | null;
  /** Seconds a `rateLimited` search says to wait. */
  retryAfter: number;
  key: string;
}

export function mockGifWorld(search = ""): MockGifWorld {
  const params = new URLSearchParams(search);
  const error = params.get("gifError");
  return {
    provider: params.get("gifProvider") === "klipy" ? "klipy" : "giphy",
    enabled: params.get("gifSearch") !== "off",
    error: MOCK_GIF_ERRORS.find((code) => code === error) ?? null,
    retryAfter: 720,
    key: MOCK_GIF_KEY,
  };
}

const GIF_NAMES = { giphy: "GIPHY", klipy: "KLIPY" } as const;

/** The host's `{status:"error"}` result for `error`, worded as `GifError::message` words it with
 *  `provider` active (none: search Off, the team's media Off or an input check). */
function gifFailure(error: MockGifError, provider: GifProvider | null, retryAfter: number) {
  const name = provider ? GIF_NAMES[provider] : null;
  const key = name ? `${name} key` : "GIF search key";
  const message = {
    noProvider: name
      ? `GIF search has no ${name} key. The user can add one in Settings → Messaging.`
      : "GIF search is off or has no key. The user can turn it on and add a key in Settings → Messaging.",
    keychainUnavailable: `The ${key} could not be read from the OS keychain. The user can open Settings → Messaging, where the key is read while they are there to allow it.`,
    invalidKey: `${name ?? "The GIF search provider"} refused the key. The user can replace it in Settings → Messaging.`,
    rateLimited: `${name ?? "GIF"} search is paused. Try again in ${retryAfter} seconds.`,
    providerUnavailable: `${name ?? "GIF search"} is unavailable right now. Try again later.`,
    badQuery: "Bad GIF search input: the provider refused the request.",
    mediaOff: "Remote media is off for this team, so GIF search can't show anything.",
  }[error];
  return {
    status: "error" as const,
    error,
    message,
    ...(error === "rateLimited" ? { retryAfter } : {}),
  };
}

/** A GIF id as the host checks one (`gif::ID_PATTERN`). */
const GIF_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** As the store keeps a summary: one trimmed line, control and format
 *  characters dropped, at most 280 characters (code points). */
function storedSummary(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const line = v
    .replace(/\s+/g, " ")
    // eslint-disable-next-line no-control-regex -- dropping control characters is the point
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .trim();
  if (!line) return null;
  const chars = Array.from(line);
  return chars.length > 280 ? `${chars.slice(0, 279).join("").trimEnd()}…` : line;
}

const ROLE_INBOXES = new Set(["triage", "reviewer"]);

function queued(): InboxDelivery {
  return {
    state: "queued",
    pickedUpAtMs: null,
    instance: null,
    acceptedAtMs: null,
    disposition: null,
    note: null,
    withdrawnAtMs: null,
  };
}

/**
 * The team world's inbox: the person asked Triage (role inbox) about the digest, one of its
 * running sessions picked that up, answered and asked back; a follow-up is being read, another
 * still waits in the queue, one was withdrawn, and the login lead asked Triage something it
 * accepted as no work. The Agents tab's per-agent lens, the role send, withdraw and mark-read
 * behave as the backend does. With `simulate`, a message you send is picked up a few seconds
 * later and then accepted, as a running Triage would.
 */
export function agentTeamInboxHandlers(
  emit: (event: string, payload?: unknown) => void,
  {
    simulate = false,
    sessions = [],
    gif = mockGifWorld(),
    extraRows = [],
  }: {
    simulate?: boolean;
    /** The world's sessions: the inbox read model names and tracks them. */
    sessions?: readonly AgentSessionRow[];
    /** The GIF settings the pane's GIF verbs answer from. */
    gif?: MockGifWorld;
    /** Rows added after the world's own, e.g. a message whose Reply-To is a role queue. */
    extraRows?: readonly MockInboxRow[];
  } = {},
) {
  const at = (minutesAgo: number) => Date.now() - minutesAgo * MINUTE;
  const rows: MockInboxRow[] = [
    {
      messageId: 1,
      from: "human",
      fromName: "human",
      to: "triage",
      toName: "triage",
      text: "Digest notifications stopped on Sep 30. Can you find which change did it?",
      createdAtMs: at(26 * 60),
      inReplyTo: null,
      unread: true,
      delivery: {
        state: "done",
        pickedUpAtMs: at(26 * 60 - 1),
        instance: "sess-notify-lead",
        acceptedAtMs: at(26 * 60 - 1),
        disposition: "work",
        note: "Bisecting the Sep 30 deploy.",
        withdrawnAtMs: null,
      },
    },
    {
      messageId: 2,
      from: "BUG-151#triage",
      fromName: "Notifications triage",
      to: "human",
      toName: "human",
      text: "Found it: the Sep 30 deploy moved the digest job to the new queue, and its worker never subscribes to `digest.daily`. Drafting a fix spec in BUG-151 now.",
      createdAtMs: at(17),
      inReplyTo: 1,
      unread: false,
    },
    {
      messageId: 3,
      from: "human",
      fromName: "human",
      to: "triage",
      toName: "triage",
      text: "Ignore the Sep 29 deploy, it was rolled back the same evening.",
      createdAtMs: at(3 * 60),
      inReplyTo: null,
      unread: true,
      delivery: { ...queued(), state: "withdrawn", withdrawnAtMs: at(3 * 60 - 2) },
    },
    {
      messageId: 11,
      from: "human",
      fromName: "human",
      to: "BUG-142#lead",
      toName: "Login timeout lead",
      text: "Where are we on BUG-142? I'd like the retry fix on staging before the 3pm deploy window.",
      createdAtMs: at(34),
      inReplyTo: null,
      unread: false,
    },
    {
      messageId: 12,
      from: "human",
      fromName: "human",
      to: "BUG-142#lead",
      toName: "Login timeout lead",
      text: "Post updates here rather than in the channel.",
      createdAtMs: at(33),
      inReplyTo: null,
      unread: false,
    },
    {
      messageId: 9,
      from: "BUG-142#lead",
      fromName: "Login timeout lead",
      to: "human",
      toName: "human",
      // A long report: headings, a wide table and a code block, as agents write them.
      text: [
        "# BUG-142 status",
        "",
        "## Workers",
        "",
        "| worker | task | state | notes |",
        "|---|---|---|---|",
        "| Reproduce timeout | repro on staging | done | fails after 15 min idle |",
        "| Implement retry fix | refresh-token retry | in review | 2 findings addressed |",
        "| Verify on staging | staging check | waiting on you | needs the TTL decision |",
        "",
        "Repro:",
        "",
        "```sh",
        "pnpm e2e login --idle 900 --env staging --trace on",
        "```",
      ].join("\n"),
      createdAtMs: at(30),
      inReplyTo: null,
      unread: false,
    },
    {
      messageId: 4,
      from: "BUG-142#lead",
      fromName: "Login timeout lead",
      to: "human",
      toName: "human",
      text: "Retry fix is in review; staging verification is waiting on your TTL answer.",
      createdAtMs: at(8),
      inReplyTo: null,
      unread: true,
    },
    {
      messageId: 5,
      from: "BUG-142#lead",
      fromName: "Login timeout lead",
      to: "triage",
      toName: "triage",
      text: "Is the token refresh change in BUG-142 related to the digest job? Same deploy window.",
      createdAtMs: at(2 * 60),
      inReplyTo: null,
      unread: true,
      delivery: {
        state: "accepted",
        pickedUpAtMs: at(2 * 60 - 3),
        instance: "BUG-151#triage",
        acceptedAtMs: at(2 * 60 - 3),
        disposition: "no_work",
        note: "Not related: the digest worker never touches tokens.",
        withdrawnAtMs: null,
      },
    },
    {
      messageId: 6,
      from: "BUG-151#triage",
      fromName: "Notifications triage",
      to: "human",
      toName: "human",
      text: "Should the fix also replay the digests users missed since Sep 30, or only resume from today?",
      createdAtMs: at(4),
      kind: "needs-you",
      inReplyTo: 1,
      unread: true,
    },
    {
      messageId: 7,
      from: "human",
      fromName: "human",
      to: "triage",
      toName: "triage",
      text: "Also check whether the weekly digest is affected. It runs on the same scheduler.",
      createdAtMs: at(40),
      inReplyTo: null,
      unread: true,
      delivery: {
        ...queued(),
        state: "reading",
        pickedUpAtMs: at(2),
        instance: "sess-docs-sweep",
      },
    },
    {
      messageId: 8,
      from: "human",
      fromName: "human",
      to: "triage",
      toName: "triage",
      text: "When you're done, post the replay estimate in BUG-151 so the team can plan the backfill.",
      createdAtMs: at(1),
      inReplyTo: null,
      unread: true,
      delivery: queued(),
    },
    // Two Claudes started by hand in plain tabs, talking session to session (each is
    // addressed by its tab's session id: neither has a launch record).
    {
      messageId: 9,
      from: HAND_STARTED_SESSION,
      fromName: "remote codesensemcp",
      to: REATTACHED_CLAUDE_SESSION,
      toName: "token audit",
      text: "Can you check whether the token refresh path also touches the digest scheduler?",
      createdAtMs: at(6),
      inReplyTo: null,
      unread: false,
    },
    {
      messageId: 10,
      from: REATTACHED_CLAUDE_SESSION,
      fromName: "token audit",
      to: HAND_STARTED_SESSION,
      toName: "remote codesensemcp",
      text: "It doesn't: refresh only rotates the session cookie. The scheduler reads its own service token.",
      createdAtMs: at(3),
      inReplyTo: 9,
      unread: false,
    },
    ...extraRows,
  ];
  let next = rows.length + 1;
  let humanStatus: HumanStatusView = { status: "online", updatedAtMs: 0 };
  const toView = (r: MockInboxRow) => ({
    ...r,
    toHuman: r.to === "human",
    inReplyToTeam: null,
    delivery: r.delivery ?? null,
    archivedAtMs: r.archivedAtMs ?? null,
    kind: r.kind ?? "update",
  });
  /** The rows of `agentId`'s conversation: its own, and every reply under them. */
  const threadOf = (agentId: string, sessions: readonly string[] = []) => {
    const ids = new Set<number>();
    const own = new Set([agentId, ...sessions]);
    for (const r of [...rows].sort((a, b) => a.messageId - b.messageId)) {
      if (own.has(r.to) || own.has(r.from) || (r.inReplyTo && ids.has(r.inReplyTo))) {
        ids.add(r.messageId);
      }
    }
    return ids;
  };
  /** What the backend's `emit_inbox_changed` sends: the team and the messages the change touched. */
  const inboxChanged = (messageIds: number[]) =>
    emit("agent-inbox-changed", {
      changes: [{ team: { org: MOCK_ORG_SLUG, team: MOCK_TEAM_NAME }, messageIds }],
    });
  const find = (args: Record<string, unknown>) =>
    rows.find((r) => r.messageId === Number(args.messageId));
  /** A running Triage picks a queued message up, then accepts it as work. */
  const consumeLater = (row: MockInboxRow) => {
    setTimeout(() => {
      if (row.delivery?.state !== "queued") return;
      row.delivery = {
        ...row.delivery,
        state: "reading",
        pickedUpAtMs: Date.now(),
        instance: "sess-notify-lead",
      };
      inboxChanged([row.messageId]);
      setTimeout(() => {
        if (row.delivery?.state !== "reading") return;
        row.delivery = {
          ...row.delivery,
          state: "accepted",
          acceptedAtMs: Date.now(),
          disposition: "work",
          note: "On it.",
        };
        inboxChanged([row.messageId]);
      }, 6000);
    }, 12000);
  };
  /** A session id's inbox address: its launch handle, else the id itself (a hand-opened tab). */
  const addressOf = (session: string) =>
    agentTeamSessions(globalThis.location?.search ?? "?agents=team").find(
      (r) => r.sessionId === session,
    )?.handle ?? session;
  // The session-keyed read model (`list_inbox_rollup`, `agent_read_sessions`) over the same
  // rows: a role message names its queue, and a claim names the claiming session's handle.
  const handleOf = (instance: string | null) =>
    instance ? (sessions.find((s) => s.sessionId === instance)?.handle ?? instance) : null;
  const claimState = (d: InboxDelivery): NonNullable<ConversationMessage["delivery"]> => ({
    state:
      d.state === "queued"
        ? "pending"
        : d.state === "reading"
          ? "claimed"
          : d.state === "withdrawn"
            ? "withdrawn"
            : d.state === "done"
              ? "acknowledged"
              : "accepted",
    claimedBy: handleOf(d.instance),
  });
  const toConversation = (r: MockInboxRow): ConversationMessage => {
    const role = ROLE_INBOXES.has(r.to) ? r.to : null;
    return {
      id: r.messageId,
      team: { org: MOCK_ORG_SLUG, team: MOCK_TEAM_NAME },
      from: r.from,
      fromName: r.fromName,
      to: role ? null : r.to,
      toName: role ? null : r.toName,
      toRole: role,
      text: r.text,
      contentType: r.contentType ?? "markdown",
      createdAtMs: r.createdAtMs,
      archivedAtMs: r.archivedAtMs ?? null,
      inReplyTo: r.inReplyTo,
      via: null,
      replyTo: r.replyTo ?? null,
      summary: r.summary ?? null,
      unread: r.unread,
      delivery: role ? claimState(r.delivery ?? queued()) : null,
      kind: r.kind ?? "update",
      ...(r.attachments ? { attachments: r.attachments } : {}),
    };
  };
  // The conversation a message belongs to, as the host keys it: the root's sender, or for the
  // person's own message its role queue (`#role`) or recipient.
  const conversationOf = (r: MockInboxRow): string => {
    let root = r;
    const seen = new Set<number>();
    while (root.inReplyTo && !seen.has(root.messageId)) {
      seen.add(root.messageId);
      const parent = rows.find((p) => p.messageId === root.inReplyTo);
      if (!parent) break;
      root = parent;
    }
    if (root.from !== "human") return root.from;
    return ROLE_INBOXES.has(root.to) ? `#${root.to}` : root.to;
  };
  /** The rollup's messages, each with its conversation, and the conversations' summaries. */
  const rollupConversations = () => {
    const team = { org: MOCK_ORG_SLUG, team: MOCK_TEAM_NAME };
    const sorted = [...rows].sort((a, b) => a.createdAtMs - b.createdAtMs);
    const messages = sorted.map((r) => ({ ...toConversation(r), conversation: conversationOf(r) }));
    const summaries = new Map<string, InboxConversationSummary>();
    for (const [i, r] of sorted.entries()) {
      if (r.archivedAtMs || (r.from !== "human" && r.to !== "human")) continue;
      const key = messages[i]!.conversation;
      const c = summaries.get(key) ?? {
        with: key,
        team,
        unread: 0,
        messageCount: 0,
        lastAt: 0,
        lastMessageId: 0,
        lastPreview: "",
      };
      c.messageCount += 1;
      if (r.to === "human" && r.unread) c.unread += 1;
      c.lastAt = r.createdAtMs;
      c.lastMessageId = r.messageId;
      c.lastPreview = r.summary || r.text.split("\n")[0]!.slice(0, 120);
      summaries.set(key, c);
    }
    return { messages, conversations: [...summaries.values()] };
  };
  const sessionRows = (): SessionListRow[] =>
    sessions.map((s) => ({
      handle: s.handle,
      displayName: s.displayName ?? s.handle,
      state: !s.alive ? "exited" : s.status === "paused" ? "idle" : "running",
      launchedBy: s.launchedBy ?? null,
      unread: rows.filter((r) => r.to === s.handle && r.unread).length,
      oldestUnreadAt: null,
      ...(s.story ? { story: s.story } : {}),
      ...(s.role ? { role: s.role } : {}),
      ...(s.chatWorkspaceId ? { chatWorkspaceId: s.chatWorkspaceId } : {}),
      ...(s.agentRevision
        ? {
            agent: s.agentRevision.includes("@")
              ? s.agentRevision.slice(0, s.agentRevision.lastIndexOf("@"))
              : s.agentRevision,
          }
        : {}),
    }));
  return {
    agent_read_sessions: () => sessionRows(),
    // The person's workspace rooms: each room a session chats in holds two posts they have not
    // read (the Party badge's count).
    workspace_chat_human_rooms: () =>
      [...new Set(sessions.map((s) => s.chatWorkspaceId).filter(Boolean))].map((id) => ({
        workspaceId: id,
        unread: 2,
        agents: sessions.filter((s) => s.chatWorkspaceId === id).length,
      })),
    // The login lead's thread has pinned its status message as a live preview, and a test
    // run that stopped answering; every other thread has none.
    agent_pins: (args: Record<string, unknown>) => {
      const team = (args.team ?? {}) as { org?: string; team?: string };
      const lead = args.agentId === "builtin/claude" && args.storyId === "BUG-142";
      // What the pins read says each pinned message is, from the store.
      const pinned = (id: number) => {
        const r = rows.find((row) => row.messageId === id);
        return {
          from: r?.from ?? "BUG-142#lead",
          createdAtMs: r?.createdAtMs ?? at(8),
          text: r?.text ?? "",
          contentType: r?.contentType ?? null,
          summary: r?.summary ?? null,
        };
      };
      return {
        status: "pins",
        org: team.org ?? "",
        team: team.team ?? "",
        agentId: String(args.agentId ?? ""),
        storyId: String(args.storyId ?? ""),
        pins: lead
          ? [
              {
                messageId: 4,
                position: 0,
                pinnedBy: "BUG-142#lead",
                pinnedAtMs: at(8),
                message: pinned(4),
                preview: {
                  shortName: "Review",
                  value: "0H 0M 0L",
                  status: "on-track",
                  chart: {
                    kind: "segments",
                    segments: ["on-track", "on-track"],
                    label: "2 rounds",
                  },
                  lines: ["R2 clean", "Merge card next"],
                },
                previewAtMs: at(8),
              },
              {
                messageId: 9,
                position: 1,
                pinnedBy: "BUG-142#lead",
                pinnedAtMs: at(30),
                message: pinned(9),
                preview: {
                  shortName: "Tests",
                  value: "48",
                  unit: "passed",
                  status: "not-updating",
                },
                previewAtMs: at(30),
              },
            ]
          : [],
      };
    },
    get_human_status: () => humanStatus,
    set_human_status: (args: Record<string, unknown>) => {
      // The real command's enum refuses anything else at deserialization.
      if (!["online", "away", "busy", "offline"].includes(String(args.status)))
        throw new Error(`unknown variant \`${String(args.status)}\``);
      const note = typeof args.note === "string" && args.note ? args.note : undefined;
      humanStatus = {
        status: args.status as HumanStatusView["status"],
        ...(note ? { note } : {}),
        updatedAtMs: Date.now(),
      };
      // Not team-scoped, so a broad nudge with no `changes`, as the backend sends it.
      emit("agent-inbox-changed");
      return humanStatus;
    },
    // The read model's `inbox(query)`: a session filter lists every message to or from that
    // session (and its replies); a role adds that role inbox.
    agent_read_inbox: (args: Record<string, unknown>) => {
      const query = (args.query ?? {}) as { sessionId?: string; role?: string; kind?: string };
      const addresses = [
        ...(query.sessionId ? [addressOf(query.sessionId)] : []),
        ...(query.role ? [query.role] : []),
      ];
      const thread = addresses.length ? threadOf(addresses[0]!, addresses.slice(1)) : null;
      const messages = rows
        .filter((r) => !thread || thread.has(r.messageId))
        .filter((r) => !query.kind || (r.kind ?? "update") === query.kind)
        .sort((a, b) => b.messageId - a.messageId)
        .map(toView);
      return { messages, humanUnread: rows.filter((r) => r.to === "human" && r.unread).length };
    },
    // The read model's count-only needs-you read: unread, unarchived needs-you mail to human.
    agent_read_needs_you_count: () => ({
      count: rows.filter(
        (r) => r.to === "human" && r.unread && !r.archivedAtMs && r.kind === "needs-you",
      ).length,
    }),
    // One session's conversation: everything it sent or received, and its role queue's mail.
    list_session_inbox: (args: Record<string, unknown>) => {
      // A handle or a tab session id, as the real read takes either.
      const handle = addressOf(String(args.handle ?? ""));
      const role = sessions.find((s) => s.handle === handle)?.role ?? null;
      const roles = role && ROLE_INBOXES.has(role) ? [role] : [];
      return {
        handle,
        roles,
        messages: [...rows]
          .filter((r) => r.from === handle || r.to === handle || roles.includes(r.to))
          .sort((a, b) => a.createdAtMs - b.createdAtMs)
          .map(toConversation),
      };
    },
    // One saved agent + story thread's conversation: every listed session of the thread; a live
    // seat leaves out the thread's other live seats, as the real read does.
    list_thread_inbox: (args: Record<string, unknown>) => {
      const agentId = String(args.agentId ?? "")
        .split("@")[0]!
        .trim();
      const storyId = String(args.storyId ?? "").trim();
      const members = sessions.filter(
        (s) => (s.agentRevision ?? "").split("@")[0] === agentId && (s.story ?? "") === storyId,
      );
      const seat = members.find(
        (s) => s.alive && (s.handle === args.session || s.sessionId === args.session),
      );
      const kept = members.filter((s) => !seat || s === seat || !s.alive).map((s) => s.handle);
      return {
        agentId,
        storyId,
        handle: seat?.handle ?? members.find((s) => s.alive)?.handle ?? kept.at(-1) ?? "",
        sessions: kept,
        addresses: kept,
        roles: [],
        messages: [...rows]
          .filter((r) => kept.includes(r.from) || kept.includes(r.to))
          .sort((a, b) => a.createdAtMs - b.createdAtMs)
          .map(toConversation),
      };
    },
    // A role's chat across its handoffs, as the real read builds it: the sessions of the same
    // saved agent (any revision) linked by `launchedBy` before and after the asked one, plus its
    // agent + story thread, oldest first; a session ends when the next one starts.
    list_role_chat: (args: Record<string, unknown>) => {
      const asked = String(args.sessionId ?? "");
      const savedAgent = (s: AgentSessionRow) => (s.agentRevision ?? "").split("@")[0]!;
      const start = sessions.find((s) => s.sessionId === asked || s.handle === asked);
      if (!start || !savedAgent(start)) return { sessions: [], messages: [] };
      const same = sessions.filter((s) => savedAgent(s) === savedAgent(start));
      const chain = new Set<AgentSessionRow>([start]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const s of same) {
          if (chain.has(s)) continue;
          const linked = [...chain].some(
            (c) =>
              s.launchedBy === c.handle ||
              c.launchedBy === s.handle ||
              (!!start.story && s.story === start.story && c === start),
          );
          if (linked) {
            chain.add(s);
            grew = true;
          }
        }
      }
      const ordered = [...chain].sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0));
      const handles = new Set(ordered.flatMap((s) => [s.handle, s.sessionId]));
      return {
        sessions: ordered.map((s, i) => ({
          sessionId: s.sessionId,
          handle: s.handle,
          startedAtMs: s.startedAtMs ?? 0,
          endedAtMs: s.alive ? null : (ordered[i + 1]?.startedAtMs ?? Date.now()),
        })),
        messages: [...rows]
          .filter((r) => handles.has(r.from) || handles.has(r.to))
          .sort((a, b) => a.createdAtMs - b.createdAtMs)
          .map(toConversation),
      };
    },
    list_inbox_rollup: () => ({
      ...rollupConversations(),
      roles: [...ROLE_INBOXES].map((role) => {
        const holder = sessions.find((s) => s.alive && s.role === role)?.handle ?? null;
        const name = sessions.find((s) => s.handle === holder)?.displayName ?? holder;
        return {
          role,
          holder,
          pending: rows.filter((r) => r.to === role && (r.delivery ?? queued()).state === "queued")
            .length,
          note: holder ? `held by ${name}` : "no live holder",
        };
      }),
    }),
    send_inbox_as_human: (args: Record<string, unknown>) => {
      const text = String(args.text ?? "");
      const media = humanMedia(args.media);
      if (typeof media === "string") return { status: "invalid", message: media };
      // The person's own image, staged from a drop or paste: cached here, nothing to fetch.
      const imageCount = Array.isArray(args.imageTokens)
        ? args.imageTokens.length
        : typeof args.imageToken === "string" && args.imageToken
          ? 1
          : 0;
      if (imageCount > 8) {
        return { status: "invalid", message: "send at most 8 images in one message" };
      }
      if (imageCount > 0 && media) {
        return { status: "invalid", message: "Not sent: a picture or a GIF, not both." };
      }
      if (!text.trim() && !media && imageCount === 0) {
        return { status: "invalid", message: "text must not be blank" };
      }
      const raw = String(args.to ?? "").trim();
      const bare = raw.replace(/^@/, "");
      // `role:<id>` (the Reply-To spelling, also after `#`) names the role `<id>`.
      const roleName = (r: string) =>
        r
          .trim()
          .replace(/^role:/, "")
          .trim();
      // A bare name is a session when one answers to it, else a role (the real contract).
      const role = raw.startsWith("#")
        ? roleName(raw.slice(1))
        : raw.startsWith("role:")
          ? roleName(raw)
          : !raw.startsWith("@") &&
              ROLE_INBOXES.has(bare) &&
              !sessions.some((s) => s.handle === bare)
            ? bare
            : null;
      if (role === "") return { status: "invalid", message: "role must not be blank" };
      const to = role ?? bare.trim();
      // The real send refuses a blank recipient and a role queue named `human`.
      if (!to) return { status: "invalid", message: "Not sent: no recipient." };
      if (role === "human") return { status: "invalid", message: "Not sent: human is not a role." };
      if (role && (media || imageCount > 0)) {
        return { status: "invalid", message: "Not sent: media can't go to a role queue." };
      }
      const messageId = next++;
      const row: MockInboxRow = {
        messageId,
        from: "human",
        fromName: "human",
        to,
        toName: sessions.find((s) => s.handle === to)?.displayName ?? to,
        text,
        createdAtMs: Date.now(),
        inReplyTo: typeof args.inReplyTo === "number" ? args.inReplyTo : null,
        unread: true,
        contentType: (args.contentType as MockInboxRow["contentType"]) ?? null,
        summary: storedSummary(args.summary),
        ...(role ? { delivery: queued() } : {}),
        ...(media ? { attachments: [media] } : {}),
        ...(imageCount > 0
          ? {
              attachments: Array.from({ length: imageCount }, () => ({
                kind: "image",
                alt: "Image",
                state: "cached",
                mime: "image/png",
              })),
            }
          : {}),
      };
      rows.push(row);
      // Answering a message reads it, as the real send does (`mark_answered`).
      const answered = rows.find((r) => r.messageId === row.inReplyTo && r.to === "human");
      if (answered) answered.unread = false;
      if (simulate && role && ROLE_INBOXES.has(role)) consumeLater(row);
      inboxChanged([row.messageId, ...(answered ? [answered.messageId] : [])]);
      return { status: "sent", messageId };
    },
    list_inbox_messages: (args: Record<string, unknown>) => {
      const scope = (args.scope as string | undefined) ?? "to-human";
      const agent = typeof args.recipientAgentId === "string" ? args.recipientAgentId.trim() : "";
      const sessions = Array.isArray(args.sessions) ? args.sessions.map(String) : [];
      const thread = agent ? threadOf(agent, sessions) : null;
      const messages = rows
        .filter((r) =>
          scope === "all" ? true : scope === "to-agents" ? r.to !== "human" : r.to === "human",
        )
        .filter((r) => !thread || thread.has(r.messageId))
        .sort((a, b) => b.messageId - a.messageId)
        .map(toView);
      return { messages, humanUnread: rows.filter((r) => r.to === "human" && r.unread).length };
    },
    mark_inbox_message_read: (args: Record<string, unknown>) => {
      const row = find(args);
      if (row && row.to === "human" && row.unread) {
        row.unread = false;
        inboxChanged([row.messageId]);
      }
      return undefined;
    },
    mark_inbox_messages_read: (args: Record<string, unknown>) => {
      const ids = new Set(Array.isArray(args.messageIds) ? args.messageIds.map(Number) : []);
      let changed = 0;
      const touched: number[] = [];
      for (const row of rows)
        if (ids.has(row.messageId) && row.to === "human" && row.unread) {
          row.unread = false;
          changed += 1;
          touched.push(row.messageId);
        }
      if (changed > 0) inboxChanged(touched);
      return changed;
    },
    mark_inbox_messages_unread: (args: Record<string, unknown>) => {
      const ids = new Set(Array.isArray(args.messageIds) ? args.messageIds.map(Number) : []);
      let changed = 0;
      const touched: number[] = [];
      for (const row of rows)
        if (ids.has(row.messageId) && row.to === "human" && !row.unread) {
          row.unread = true;
          changed += 1;
          touched.push(row.messageId);
        }
      if (changed > 0) inboxChanged(touched);
      return changed;
    },
    mark_inbox_messages_archived: (args: Record<string, unknown>) => {
      const ids = new Set(Array.isArray(args.messageIds) ? args.messageIds.map(Number) : []);
      let changed = 0;
      const touched: number[] = [];
      for (const row of rows) {
        if (ids.has(row.messageId) && row.to === "human" && !row.archivedAtMs) {
          row.archivedAtMs = Date.now();
          row.unread = false;
          changed += 1;
          touched.push(row.messageId);
        }
      }
      if (changed > 0) inboxChanged(touched);
      return changed;
    },
    unarchive_inbox_messages: (args: Record<string, unknown>) => {
      const ids = new Set(Array.isArray(args.messageIds) ? args.messageIds.map(Number) : []);
      const unread = new Set(
        Array.isArray(args.restoreUnread) ? args.restoreUnread.map(Number) : [],
      );
      let changed = 0;
      const touched: number[] = [];
      for (const row of rows) {
        if (ids.has(row.messageId) && row.to === "human" && row.archivedAtMs) {
          row.archivedAtMs = null;
          if (unread.has(row.messageId)) row.unread = true;
          changed += 1;
          touched.push(row.messageId);
        }
      }
      if (changed > 0) inboxChanged(touched);
      return changed;
    },
    withdraw_inbox_message: (args: Record<string, unknown>) => {
      const row = find(args);
      if (!row || row.to === "human") return { status: "notFound" };
      const delivery = row.delivery;
      if (!delivery) {
        if (!row.unread) return { status: "tooLate", state: "done" };
        row.delivery = { ...queued(), state: "withdrawn", withdrawnAtMs: Date.now() };
      } else if (delivery.state === "withdrawn") {
        return { status: "withdrawn", withdrawnAtMs: delivery.withdrawnAtMs };
      } else if (delivery.state !== "queued") {
        return { status: "tooLate", state: delivery.state };
      } else {
        row.delivery = { ...delivery, state: "withdrawn", withdrawnAtMs: Date.now() };
      }
      inboxChanged([row.messageId]);
      return { status: "withdrawn", withdrawnAtMs: row.delivery.withdrawnAtMs };
    },
    reply_as_human: (args: Record<string, unknown>) => {
      const text = String(args.text ?? "");
      const media = humanMedia(args.media);
      if (typeof media === "string") return { status: "invalid", message: media };
      if (!text.trim() && !media) return { status: "invalid", message: "text must not be blank" };
      const parent = find(args);
      if (!parent) return { status: "invalid", message: "unknown message" };
      // The reply goes to the message's Reply-To when it names one, else to its sender, and a
      // `role:<id>` there is that role's queue (`role:human` still means the person), as the
      // real `reply_as` routes it. The person's media never goes to a role queue (v1).
      const target = parent.replyTo ?? parent.from;
      const named = target.startsWith("role:") ? target.slice("role:".length).trim() : null;
      const role = named && named.toLowerCase() !== "human" ? named : null;
      if (role && media) {
        return { status: "invalid", message: "Not sent: media can't go to a role queue." };
      }
      const to = role ?? (named ? "human" : target);
      const messageId = next++;
      const row: MockInboxRow = {
        messageId,
        from: "human",
        fromName: "human",
        to,
        toName:
          to === parent.from
            ? parent.fromName
            : (sessions.find((s) => s.handle === to)?.displayName ?? to),
        text,
        createdAtMs: Date.now(),
        inReplyTo: parent.messageId,
        unread: true,
        ...(role ? { delivery: queued() } : {}),
        ...(media ? { attachments: [media] } : {}),
      };
      rows.push(row);
      if (simulate && role && ROLE_INBOXES.has(role)) consumeLater(row);
      inboxChanged([messageId]);
      return { status: "sent", messageId };
    },
    // The Inbox pane's GIF provider read: settings only, so no key and no search.
    gif_provider_page: () => {
      if (gif.error === "mediaOff") return gifFailure("mediaOff", null, gif.retryAfter);
      if (!gif.enabled) return gifFailure("noProvider", null, gif.retryAfter);
      return { status: "ok", provider: gif.provider };
    },
    // The Inbox pane's GIF search: a query matches titles, ids name candidates. The checks run
    // in the host's order: the team's media, the input, search Off, the provider, then the key
    // and the provider's own answer (the world's `error`).
    gif_search_page: (args: Record<string, unknown>) => {
      if (gif.error === "mediaOff") return gifFailure("mediaOff", null, gif.retryAfter);
      const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : null;
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : null;
      if ((query === null) === (ids === null) || query === "") {
        return { status: "error", error: "badQuery", message: "Pass a search or GIF ids." };
      }
      if (!gif.enabled) return gifFailure("noProvider", null, gif.retryAfter);
      if (args.provider != null && args.provider !== gif.provider) {
        return {
          status: "error",
          error: "badQuery",
          message: `Bad GIF search input: provider is not the active GIF provider (the active provider is ${GIF_NAMES[gif.provider]}).`,
        };
      }
      if (gif.error) return gifFailure(gif.error, gif.provider, gif.retryAfter);
      const limit = typeof args.limit === "number" ? args.limit : 10;
      const candidates = mockGifs(gif.provider)
        .filter((g) =>
          ids ? ids.includes(g.id) : g.title.toLowerCase().includes(query!) || query === "gif",
        )
        .slice(0, limit);
      return { status: "ok", provider: gif.provider, candidates };
    },
    // A pick: any well-formed id is accepted, and one no search returned is a quiet no-op.
    gif_picked: (args: Record<string, unknown>) =>
      (args.provider === "giphy" || args.provider === "klipy") &&
      typeof args.id === "string" &&
      GIF_ID.test(args.id)
        ? { status: "ok" }
        : { status: "error", error: "badQuery", message: "Bad GIF search input: unknown GIF." },
    send_role_message_cmd: (args: Record<string, unknown>) => {
      const text = String(args.text ?? "");
      if (!text.trim()) return { status: "invalid", message: "text must not be blank" };
      const role = String(args.role);
      const messageId = next++;
      const row: MockInboxRow = {
        messageId,
        from: String(args.sender),
        fromName: String(args.sender),
        to: role,
        toName: role,
        text,
        createdAtMs: Date.now(),
        inReplyTo: null,
        unread: true,
        delivery: queued(),
      };
      rows.push(row);
      if (simulate && ROLE_INBOXES.has(role)) consumeLater(row);
      inboxChanged([messageId]);
      return { status: "sent", messageId, deliveryId: messageId };
    },
  };
}
