// SPDX-License-Identifier: MIT
import { applyFieldPatch } from "@/shared/lib/field-patch";
import { CAPABILITY_KEYS } from "@/shared/lib/capabilities";
import { CODESENSE_DOCS_README, CODESENSE_DOCS_TEAM } from "@/shared/lib/codesense-docs";
import type { HandlerRegistry } from "../mock-router";
import type { Org, OrgSummary, Team } from "@/shared/types/domain";
import type { LoadedOrg } from "@/shared/types/registry";
import {
  MOCK_CODESENSE_ORG_SLUG,
  MOCK_TEAM_NAME,
  mockAppState,
  mockCodesenseLoadedOrg,
  mockCodesenseOrg,
  mockCodesenseOrgSummary,
  mockDependencyStatus,
  mockFirstRunAppState,
  mockFreshInstallAppState,
  mockLoadedOrg,
  mockOrg,
  mockOrgSummary,
  mockSourceRepoSlug,
  MOCK_USER,
  TEAM_CONTENT_PATH,
} from "../fixtures";
import type { MockScenario } from "../scenario";
import type { LocalProfileStatus } from "@/shared/stores/local-profile-store";
import type { ShellKind, TerminalShellInfo } from "@/tauri/commands";

/** Project the org's team list from the scenario: no team past the
 *  NoTeamInOrg rung, otherwise the single default team carrying
 *  `sourceRepoCount` declared repos (which the NoSourceRepos rung drops to
 *  zero). */
function scenarioTeams(scenario: MockScenario): Team[] {
  if (!scenario.hasTeam) return [];
  const source_repos = Array.from({ length: scenario.sourceRepoCount }, () => ({
    ...mockSourceRepoSlug,
  }));
  return [{ name: MOCK_TEAM_NAME, source_repos }];
}

/** A context repo of the `?repos=edge` world, with one team. */
function edgeRepo(slug: string, displayName: string, remoteUrl: string | null) {
  const org_root = `/mock/users/${MOCK_USER.userId}/orgs/${slug}`;
  const org: Org = {
    slug,
    display_name: displayName,
    created_at: "2026-01-01T00:00:00Z",
    remote_url: remoteUrl,
    config_flags: {},
    people: [],
    teams: [{ name: MOCK_TEAM_NAME, source_repos: [] }],
    org_root,
  };
  const summary: OrgSummary = {
    slug,
    display_name: displayName,
    has_remote: remoteUrl != null,
    remote_url: remoteUrl,
    org_root,
  };
  const loaded: LoadedOrg = {
    slug,
    root: org_root,
    org,
    partial: { org_yml: null, people_yml: null, teams_yml: null },
    file_errors: [],
  };
  return { org, summary, loaded };
}

/** `?repos=edge`: beside the fixture repo, a remote repo whose name runs long and a local repo
 *  with a bare slug and no remote, for the title bar's and the switcher's edge cases. */
const EDGE_REPOS = [
  edgeRepo(
    "acme/a-context-repo-with-a-deliberately-very-long-name-for-truncation",
    "A Context Repo With A Deliberately Very Long Name For Truncation",
    "https://github.com/acme/a-context-repo-with-a-deliberately-very-long-name-for-truncation.git",
  ),
  edgeRepo("scratch", "Scratch", null),
];

const mockLocalProfile = {
  principal: String(MOCK_USER.userId),
  displayName: MOCK_USER.displayName,
  machineOwner: { kind: "legacyGithub" as const, id: MOCK_USER.userId },
};

const mockLocalProfileStatus: LocalProfileStatus = {
  active: mockLocalProfile,
  profiles: [mockLocalProfile],
  privateAuthority: null,
  metadataRecovery: { pending: false, error: null },
};

/** The handful of commands the boot sequence awaits before it can land in a
 *  workspace: local profile, dependency check, persisted-state load, and org
 *  discovery. Returning ready + fixture shapes drives the REAL boot flow past
 *  every gate — no store-internal seeding required.
 *
 *  Org discovery is scenario-driven so the empty-state ladder's upper rungs are
 *  reachable: `hasOrg` gates whether any org is discoverable (NoOrg), and the
 *  loaded org's team list reflects `hasTeam` / `sourceRepoCount` (NoTeamInOrg,
 *  NoSourceRepos). Everything else is scenario-independent. */
export function bootHandlers(scenario: MockScenario, search = ""): HandlerRegistry {
  let savedAppState: string | null = null;
  const freshInstall = !scenario.hasOrg && new URLSearchParams(search).get("firstLaunch") === "on";
  const firstState = freshInstall ? mockFreshInstallAppState : mockFirstRunAppState;
  const appState = () => savedAppState ?? (scenario.hasOrg ? mockAppState : firstState);
  const patched = (patch: string) =>
    JSON.stringify(applyFieldPatch(JSON.parse(appState()), JSON.parse(patch)));
  const teams = scenarioTeams(scenario);
  const org: Org = { ...mockOrg, teams };
  const loadedOrg: LoadedOrg = { ...mockLoadedOrg, org };
  // SW-UX (app-flow redesign): the default "CodeSense" reference org is ALWAYS
  // discoverable (it ships auto-added on launch), listed FIRST; the user's own org
  // follows per scenario. This is what makes the workspace switcher show the
  // pinned CodeSense help workspace alongside the user's work.
  const edge = scenario.hasOrg && new URLSearchParams(search).get("repos") === "edge";
  const edgeRepos = edge ? EDGE_REPOS : [];
  const orgSummaries = [
    mockCodesenseOrgSummary,
    ...(scenario.hasOrg ? [mockOrgSummary] : []),
    ...edgeRepos.map((repo) => repo.summary),
  ];

  return {
    // A fixed build id, so the About line reads the same in every mock run.
    get_build_info: () => ({
      version: "0.1.1",
      sha: "6de0eff5f",
      branch: "integration/tiles-mw-memes",
      builtAt: "2026-12-10T22:00Z",
      features: ["browser-engine"],
      profile: "debug",
    }),
    // The mock user is the selected local profile, so every principal-scoped read
    // (persisted state, shortcuts, watchers) resolves to them.
    local_profile_status: () => mockLocalProfileStatus,
    // Which optional features this OS supports: macOS, every one on.
    get_platform_caps: () => CAPABILITY_KEYS.map((key) => ({ key, on: true, reason: null })),
    get_dependency_status: () => mockDependencyStatus,
    // SW-UX (app-flow redesign): a brand-new user with NO org of their own
    // (`!hasOrg`) lands IN the default CodeSense reference org (help content);
    // everyone else resumes their own workspace.
    // App state round-trips in memory for the session (a reload starts fresh), so
    // what the app saves — layout, settings, dashboard prefs — reads back.
    load_app_state: appState,
    save_app_state: (args) => {
      if (typeof args.state === "string")
        savedAppState = args.patch ? patched(args.state) : args.state;
      return undefined;
    },
    // A satellite's key patch merges like `save_app_state`'s patch; Rust checks its keys.
    patch_app_state_keys: (args) => {
      if (typeof args.state === "string") savedAppState = patched(args.state);
      return undefined;
    },
    // SW-LN-B20: the frontend declares the local guest session; nothing to track in mock mode.
    // The window registry: one window, `main`, which owns every item. With `?window=<label>` and
    // `?item=<path in the team's content>`, that satellite holds the one tab item.
    window_get_slice: () =>
      satelliteSlice(search) ?? {
        label: "main",
        kind: "main",
        version: 1,
        layoutRef: null,
        items: [],
        pending: false,
        owners: {},
      },
    window_ready: () => undefined,
    window_main_state_applied: () => ({ notices: [] }),
    window_returning: () => [],
    window_confirm_main_flush: () => undefined,
    window_remap_item: () => ({ status: "notHeld" }),
    window_close_item: () => false,
    window_open_in_main: () => undefined,
    window_team_content_root: (args) => {
      const [slug, name] = String(args.team).split(":");
      const org = [mockOrg, mockCodesenseOrg, ...edgeRepos.map((repo) => repo.org)].find(
        (each) => each.slug === slug,
      );
      if (!org?.teams.some((team) => team.name === name)) throw new Error("unknown_team");
      return `${org.org_root}/${name}/content`;
    },
    window_team_removed: () => [],
    window_rekey_team: () => ({
      label: "main",
      kind: "main",
      version: 1,
      layoutRef: null,
      items: [],
      pending: false,
      owners: {},
    }),
    set_guest_session: () => undefined,
    // SW-LN-B47: no on-disk guest marker in mock mode.
    get_guest_session: () => false,
    discover_local_orgs: () => orgSummaries,
    // SW-OC-16: the bundled docs repo is already placed in mock mode.
    ensure_codesense_docs: () => ({
      org_slug: MOCK_CODESENSE_ORG_SLUG,
      org_root: mockCodesenseOrgSummary.org_root,
      team: CODESENSE_DOCS_TEAM,
      readme_path: `${mockCodesenseOrgSummary.org_root}/${CODESENSE_DOCS_README}`,
      placement: "kept",
    }),
    // SW-ODC-11: the bundled sample source repo (always available in mock mode).
    ensure_sample_repo: () => ({
      root: `${mockCodesenseOrgSummary.org_root}/sample-source-repo`,
      bundledCommit: "0000000000000000000000000000000000000000",
      placement: "kept",
      available: true,
      refusedReason: null,
    }),
    // Resolve the requested org by slug — the CodeSense reference org or the
    // user's own org — so switching between them in the dropdown loads the right one.
    load_org_cmd: (args) =>
      String(args.slug) === MOCK_CODESENSE_ORG_SLUG
        ? mockCodesenseLoadedOrg
        : (edgeRepos.find((repo) => repo.org.slug === String(args.slug))?.loaded ?? loadedOrg),

    // R-10 per-repo workspace overrides. A first-run workspace has no overrides
    // yet, so an empty config is the honest answer — and it clears the
    // "Workspace config failed to load" degraded-toast the unmocked throw
    // produced on team resolution.
    load_workspace_config: () => ({ repos: {} }),
    save_workspace_config: () => undefined,

    // The agent roster the right pane would render. The automations/agents surface is carved OUT of the
    // onboarding branch, so there is no seeded fleet here — an empty roster is the honest answer.
    dashboard_list_sessions: () => [],
    wv_list_roster: () => [],
    // No agents, so no messages between them.
    list_inbox_messages: () => ({ messages: [], humanUnread: 0 }),
    // The page bridge's agents read model: nothing running, nothing queued.
    agent_read_sessions: () => [],
    agent_read_inbox: () => ({ messages: [], humanUnread: 0 }),
    agent_read_needs_you_count: () => ({ count: 0 }),
    list_inbox_rollup: () => ({ messages: [], roles: [] }),
    agent_read_roles: () => ({ roles: [] }),

    // The pipeline tree scan. The automation story subjects are carved OUT of the onboarding branch, so an
    // empty tree (no epics, no stories) is the honest answer for a fresh onboarding surface.
    scan_pipeline_tree: (args) => ({
      dirPath: "",
      dirName: "",
      absoluteDirPath: String(args.teamContentPath).replace(/\/+$/, ""),
      stories: [],
      subEpics: [],
      orderError: null,
      mainDoc: null,
    }),

    // On-disk worktrees. No seeded story worktrees on the onboarding branch — an empty list is honest.
    list_worktrees: () => [],

    // Inert backend infrastructure, not UI data: mock mode has no filesystem
    // watcher, no update channel, and no native OS menu. A loud stub here would
    // only spam the console on every boot with a gap no UI author can act on, so
    // these are honest no-ops.
    start_watching: () => undefined,
    check_for_update: () => null,
    rebuild_menu: () => undefined,

    // SW-AU-UI-1: RF-29 has NO PTY. Terminals open through the mock terminal host
    // (`handlers/terminal-layout`); typing and resizing are inert — no live output
    // ever fires, so a terminal shows only its canned scrollback. The real backend
    // streams the live shell here.
    write_pty: () => undefined,
    resize_pty: () => undefined,

    // SW-LN-35: Settings → Terminal shell. Mock mode has no login shell to read,
    // so it reports the macOS default and its accepted kinds, and echoes back
    // whatever override is set.
    terminal_shell_info: () => mockShellInfo(undefined),
    set_terminal_shell_override: (args) => mockShellInfo(args.shell as string | null | undefined),
  };
}

function mockShellInfo(override: string | null | undefined): TerminalShellInfo {
  const acceptedKinds: ShellKind[] = ["zsh", "bash", "fish"];
  const overridePath = override?.trim() || null;
  const overrideKind = overridePath?.startsWith("/")
    ? acceptedKinds.find((kind) => overridePath.split("/").pop() === kind)
    : undefined;
  const usable = overridePath != null && overrideKind != null;
  return {
    path: usable ? overridePath : "/bin/zsh",
    kind: overrideKind ?? "zsh",
    source: usable ? "override" : "env",
    detectedPath: "/bin/zsh",
    overridePath,
    overrideRejected: overridePath != null && !usable,
    unsupportedShell: null,
    acceptedKinds,
  };
}

/** The slice of the satellite `?window=` names, holding the `?item=` tab; null without both. */
function satelliteSlice(search: string) {
  const params = new URLSearchParams(search);
  const label = params.get("window");
  const item = params.get("item");
  if (!label || label === "main" || !item) return null;
  return {
    label,
    kind: "satellite",
    number: 2,
    version: 1,
    layoutRef: null,
    items: [
      {
        kind: "tab",
        team: `${mockOrg.slug}:${MOCK_TEAM_NAME}`,
        id: `${TEAM_CONTENT_PATH}/${item}`,
      },
    ],
    pending: false,
  };
}
