// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, act, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders as render } from "../../../../tests/support/helpers/render-with-providers";

import { useOrgStore } from "@/shared/stores/org-store";
import { useUiStore } from "@/shared/stores/ui-store";
import type { Org, Team, CurrentUser } from "@/shared/types/domain";
import { installMachinesBackend } from "@/features/machines/__test-utils__/machines-backend";
import { useRoutinesStore } from "@/features/routines/stores/routines-store";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { useScratchTeamUseStore } from "@/shared/stores/scratch-team-use-store";

// SW-OC-28: the title bar's identity menu — one trigger after the traffic lights naming the
// context repo, one menu holding the context repos, what's yours, and the app's destinations. No
// team shows anywhere. Seam-level: rows drive the REAL org / ui / viewer stores; only the tab
// openers (other features' surfaces) are stubbed so we can see which one fires.

const {
  mockToastInfo,
  mockOpenWorkspaces,
  mockPickFolder,
  mockAttach,
  mockOpenScratchSpace,
  mockOpenAgents,
  mockOpenSetup,
  mockOpenDocs,
  mockOpenForeman,
  mockForemanMail,
  mockOpenRoutines,
  mockOpenMachines,
  mockOpenDashboards,
  mockOpenAppSettings,
  mockGetScratchTeamUse,
  mockSetScratchTeamUse,
} = vi.hoisted(() => ({
  mockToastInfo: vi.fn(),
  mockOpenWorkspaces: vi.fn(),
  mockPickFolder: vi.fn(),
  mockAttach: vi.fn(),
  mockOpenScratchSpace: vi.fn(),
  mockOpenAgents: vi.fn(),
  mockOpenSetup: vi.fn(),
  mockOpenDocs: vi.fn(() => true),
  mockOpenForeman: vi.fn(),
  mockForemanMail: vi.fn(() => false),
  mockOpenRoutines: vi.fn(),
  mockOpenMachines: vi.fn(),
  mockOpenDashboards: vi.fn(),
  mockOpenAppSettings: vi.fn(),
  mockGetScratchTeamUse: vi.fn(() => Promise.resolve(true)),
  mockSetScratchTeamUse: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/features/scratch-space/scratch-space-virtual-tab", () => ({
  openScratchSpace: mockOpenScratchSpace,
}));
vi.mock("@/features/org/lib/codesense-docs-landing", () => ({
  openCodesenseSetup: mockOpenSetup,
  openCodesenseDocs: mockOpenDocs,
}));
vi.mock("@/features/agents/agents-virtual-tab", () => ({ openAgents: mockOpenAgents }));
vi.mock("@/features/foreman/open-foreman", () => ({ openForeman: mockOpenForeman }));
vi.mock("@/features/foreman/use-foreman-mail", () => ({
  useForemanMailWaiting: mockForemanMail,
}));
vi.mock("@/features/routines/routines-virtual-tab", () => ({ openRoutines: mockOpenRoutines }));
vi.mock("@/features/dashboard-publishing/dashboards-virtual-tab", () => ({
  openDashboards: mockOpenDashboards,
}));
vi.mock("@/features/shell/machines-virtual-tab", () => ({ openMachines: mockOpenMachines }));
vi.mock("@/features/settings/lib/open-settings", () => ({ openAppSettings: mockOpenAppSettings }));
vi.mock(import("@/features/routines/stores/routines-store"), async (importOriginal) => ({
  ...(await importOriginal()),
  // The count is seeded straight into the store; no backend read.
  watchRoutineCounts: () => () => {},
}));

vi.mock("@/features/org/lib/open-workspaces", () => ({
  openWorkspaces: mockOpenWorkspaces,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mockPickFolder }));

vi.mock(import("@/shared/lib/team-key"), async (importOriginal) => {
  const actual = await importOriginal();
  return actual;
});

vi.mock("sonner", () => ({
  toast: { info: mockToastInfo, error: vi.fn(), success: vi.fn() },
}));

// The machine registry commands stay real: the machines backend answers them
// through the invoke seam.
vi.mock(import("@/tauri/commands"), async (importOriginal) => ({
  ...(await importOriginal()),
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  saveAppState: vi.fn(() => Promise.resolve()),
  listContextAttachments: vi.fn(() => Promise.resolve([])),
  attachContextRepository: mockAttach,
  getScratchTeamUse: mockGetScratchTeamUse,
  setScratchTeamUse: mockSetScratchTeamUse,
}));

let currentUserValue: CurrentUser | null = null;
vi.mock("@/shared/lib/get-current-user", () => ({
  getCurrentUser: () => currentUserValue,
  useCurrentUser: () => currentUserValue,
  buildCurrentUser: () => currentUserValue,
}));

import { IdentityMenu } from "./identity-menu";
import { CODESENSE_DOCS_DISPLAY_NAME, CODESENSE_DOCS_SLUG } from "@/shared/lib/codesense-docs";

const TEST_USER: CurrentUser = {
  principal: "42",
  github_user_id: 42,
  github_username: "alice",
  display_name: "Alice",
  avatar_url: null,
};

function makeTeam(name: string): Team {
  return { name, source_repos: [] };
}

/** A context repo; one with an `owner/repo` slug has a remote unless `local` says not. */
function makeOrg(
  slug: string,
  displayName: string,
  teams: Team[] = [],
  { local = !slug.includes("/") }: { local?: boolean } = {},
): Org {
  return {
    slug,
    display_name: displayName,
    created_at: "2026-01-01T00:00:00Z",
    remote_url: local ? null : `https://github.com/${slug}.git`,
    config_flags: {} as Record<string, never>,
    people: [],
    teams,
    org_root: "",
  };
}

function resetStores(
  options: { orgs?: Org[]; activeOrgSlug?: string | null; activeTeamName?: string | null } = {},
) {
  currentUserValue = TEST_USER;
  useOrgStore.setState({
    orgs: options.orgs ?? [],
    activeOrgSlug: options.activeOrgSlug ?? null,
    activeTeamName: options.activeTeamName ?? null,
    shownTeamsByOrgSlug: {},
    disabledOrgSlugs: [],
    stateLoaded: true,
    hasUserIntent: false,
  });
  useUiStore.getState().closeIdentityMenu();
  useUiStore.setState({
    settingsPanelOpen: false,
    settingsInitialSection: null,
    noTeamTabs: [],
    noTeamActiveTab: null,
  });
  useRoutinesStore.setState({ runsAwaitingCount: 0 });
  useScratchTeamUseStore.setState({ byTeam: {}, saving: {} });
}

const trigger = () => screen.getByTestId("identity-menu-trigger");
const menu = () => screen.getByRole("menu");
const sectionIds = () =>
  Array.from(menu().querySelectorAll("[data-menu-section]")).map((el) =>
    el.getAttribute("data-menu-section"),
  );

async function openByClick() {
  await act(async () => {
    fireEvent.click(trigger());
  });
  return menu();
}

const ACME = "acme/widgets";
const BOLT = "bolt/yard";

/** Two context repos with remotes, the first with two teams: the everyday shape. */
function seedEveryday() {
  resetStores({
    orgs: [
      makeOrg(ACME, "Acme", [makeTeam("default"), makeTeam("platform")]),
      makeOrg(BOLT, "Bolt", [makeTeam("core")]),
    ],
    activeOrgSlug: ACME,
    activeTeamName: "default",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStores();
});

afterEach(() => {
  delete window.__CODESENSE_DASHBOARD_PUBLISH__;
  resetStores();
});

describe("IdentityMenu — trigger", () => {
  it("names the context repo alone: its repo name, with owner/repo in the tooltip", () => {
    seedEveryday();
    render(<IdentityMenu />);
    expect(screen.getByTestId("identity-menu-org")).toHaveTextContent(/^widgets$/);
    expect(trigger()).toHaveTextContent(/^widgets$/);
    expect(trigger()).toHaveAccessibleName(ACME);
    expect(trigger()).toHaveAttribute("title", ACME);
    expect(trigger()).toHaveAttribute("aria-haspopup", "menu");
    // No team, no "/" between names, and the name never hides on a narrow bar.
    expect(screen.queryByTestId("identity-menu-team")).toBeNull();
    expect(trigger().textContent).not.toContain("/");
    expect(trigger().textContent).not.toContain("default");
    expect(screen.getByTestId("identity-menu-org").className).not.toMatch(/hidden/);
  });

  it("a local repo shows its name, and its tooltip says it lives on this Mac", () => {
    resetStores({
      orgs: [makeOrg("scratch", "Scratch", [makeTeam("default")])],
      activeOrgSlug: "scratch",
      activeTeamName: "default",
    });
    render(<IdentityMenu />);
    expect(trigger()).toHaveTextContent(/^scratch$/);
    expect(trigger()).toHaveAccessibleName("scratch · this Mac");
    expect(trigger()).toHaveAttribute("title", "scratch · this Mac");
    for (const text of [trigger().textContent, trigger().getAttribute("title")]) {
      expect(text).not.toMatch(/null|undefined/);
    }
  });

  it("a local repo under an owner keeps the repo name, never the owner", () => {
    resetStores({
      orgs: [makeOrg("me/notes", "Notes", [], { local: true })],
      activeOrgSlug: "me/notes",
    });
    render(<IdentityMenu />);
    expect(trigger()).toHaveTextContent(/^notes$/);
    expect(trigger()).toHaveAccessibleName("notes · this Mac");
  });

  it("a long name truncates inside the chip, with the whole slug in the tooltip", () => {
    const long = "acme-industries/an-unusually-long-context-repository-name-for-the-platform-team";
    resetStores({ orgs: [makeOrg(long, "Long")], activeOrgSlug: long });
    render(<IdentityMenu />);
    const name = screen.getByTestId("identity-menu-org");
    expect(name).toHaveTextContent(long.split("/")[1]);
    expect(name.className).toContain("truncate");
    expect(name.className).toContain("min-w-0");
    expect(trigger()).toHaveAttribute("title", long);
  });

  it("0 context repos: 'No context repo' with the dashed mark, and a menu that offers Connect and Create", async () => {
    // SW-OC-B10: never a dead label on the first-run floor.
    render(<IdentityMenu />);
    expect(trigger()).toHaveTextContent("No context repo");
    expect(trigger()).toHaveAccessibleName("No context repo");
    expect(trigger().querySelector(".border-dashed")).not.toBeNull();
    await openByClick();
    expect(screen.getByTestId("context-repo-connect")).toHaveTextContent("Connect a context repo…");
    expect(screen.getByTestId("context-repo-create")).toHaveTextContent(
      "Create a new context repo…",
    );
    expect(screen.queryByTestId("team-switcher-scratch-items")).toBeNull();
  });

  it("the CodeSense docs active: the trigger reads CodeSense Docs with their book glyph", () => {
    resetStores({
      orgs: [makeOrg(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_DISPLAY_NAME), makeOrg(ACME, "Acme")],
      activeOrgSlug: CODESENSE_DOCS_SLUG,
    });
    render(<IdentityMenu />);
    expect(trigger()).toHaveAttribute("data-context-repo", "codesense-docs");
    expect(trigger().querySelector("svg")).not.toBeNull();
    expect(trigger()).toHaveTextContent(/^CodeSense Docs$/);
    expect(trigger()).toHaveAccessibleName("CodeSense Docs");
  });

  it("counts waiting routine runs on the Schedule row, never in the trigger's needs-you total", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    act(() => useRoutinesStore.setState({ runsAwaitingCount: 2 }));
    // A run that waits on you has posted an Inbox card, which the needs-you set counts.
    expect(screen.queryByTestId("identity-menu-attention")).toBeNull();
    expect(trigger()).toHaveAccessibleName(ACME);
    await openByClick();
    expect(screen.getByTestId("identity-menu-routines")).toHaveAccessibleName(
      "Schedule — 2 runs waiting",
    );
    expect(screen.getByTestId("identity-menu-routines-count")).toHaveTextContent("2 runs waiting");
    act(() => useRoutinesStore.setState({ runsAwaitingCount: 1 }));
    expect(screen.getByTestId("identity-menu-routines-count")).toHaveTextContent("1 run waiting");
    act(() => useRoutinesStore.setState({ runsAwaitingCount: 0 }));
    expect(screen.queryByTestId("identity-menu-routines-count")).toBeNull();
  });
});

describe("IdentityMenu — the menu", () => {
  it("opens Dashboards from the App footer only in publishing builds", async () => {
    window.__CODESENSE_DASHBOARD_PUBLISH__ = true;
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    const app = screen.getByRole("group", { name: "App" });
    expect(
      within(app)
        .getAllByRole("menuitem")
        .map((el) => el.textContent),
    ).toEqual([
      "Machines⌘⌥C",
      "Dashboards",
      "Settings⌘,",
      "Keyboard shortcuts",
      "CodeSense documentation",
    ]);
    await userEvent.click(screen.getByTestId("identity-menu-dashboards"));
    expect(mockOpenDashboards).toHaveBeenCalledOnce();
    expect(useUiStore.getState().identityMenuOpen).toBe(false);
  });
  it("hides Dashboards when the backend build flag is off", async () => {
    window.__CODESENSE_DASHBOARD_PUBLISH__ = false;
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    expect(screen.queryByTestId("identity-menu-dashboards")).toBeNull();
  });

  it("a click opens ONE menu: context repos, your private items, you, app; no team group", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    expect(useUiStore.getState().identityMenuOpen).toBe(true);
    expect(menu()).toHaveAccessibleName("Context repo and your things");
    expect(sectionIds()).toEqual(["context-repo", "you"]);
    expect(screen.queryByTestId(/^team-switcher-row-/)).toBeNull();
    expect(within(menu()).queryByText(/all teams/i)).toBeNull();
    expect(within(menu()).queryByText(/^teams? /i)).toBeNull();
    // The app group (Machines, Settings, Keyboard shortcuts, the docs) closes the menu.
    const rows = within(menu())
      .getAllByRole("menuitem")
      .map((el) => el.textContent);
    expect(rows.slice(-4)).toEqual([
      "Machines⌘⌥C",
      "Settings⌘,",
      "Keyboard shortcuts",
      "CodeSense documentation",
    ]);
    // Click-opened, focus lands on the context repo you're in.
    expect(screen.getByTestId(`org-switcher-row-${ACME}`)).toHaveFocus();
  });

  it("context repos: alphabetical, the active one checked IN PLACE (never hoisted)", async () => {
    resetStores({
      orgs: [makeOrg("o/a", "Acme"), makeOrg("o/z", "Zebra"), makeOrg("o/b", "Bolt")],
      activeOrgSlug: "o/z",
    });
    render(<IdentityMenu />);
    await openByClick();
    const rows = screen.getAllByTestId(/^org-switcher-row-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "org-switcher-row-o/a",
      "org-switcher-row-o/b",
      "org-switcher-row-o/z",
    ]);
    expect(rows[2]).toHaveAttribute("role", "menuitemradio");
    expect(rows[2]).toHaveAttribute("aria-checked", "true");
    expect(rows[0]).toHaveAttribute("aria-checked", "false");
  });

  it("each row shows the repo name, with owner/repo (or this Mac) in its tooltip", async () => {
    resetStores({
      orgs: [makeOrg(ACME, "Acme"), makeOrg("scratch", "Scratch")],
      activeOrgSlug: ACME,
    });
    render(<IdentityMenu />);
    await openByClick();
    const acme = screen.getByTestId(`org-switcher-row-${ACME}`);
    expect(acme).toHaveTextContent(/^widgets/);
    expect(acme).toHaveAttribute("title", ACME);
    const scratch = screen.getByTestId("org-switcher-row-scratch");
    expect(scratch).toHaveTextContent(/^scratch$/);
    expect(scratch).toHaveAttribute("title", "scratch · this Mac");
  });

  it("two owners with one repo name: both rows show the name, their tooltips tell them apart", async () => {
    resetStores({
      orgs: [makeOrg("acme/context", "Acme context"), makeOrg("bolt/context", "Bolt context")],
      activeOrgSlug: "acme/context",
    });
    render(<IdentityMenu />);
    await openByClick();
    const a = screen.getByTestId("org-switcher-row-acme/context");
    const b = screen.getByTestId("org-switcher-row-bolt/context");
    expect(a).toHaveTextContent(/^context/);
    expect(b).toHaveTextContent(/^context$/);
    expect(a).toHaveAttribute("title", "acme/context");
    expect(b).toHaveAttribute("title", "bolt/context");
  });

  it("orders the rows by the names they show, not the repos' display names", async () => {
    resetStores({
      orgs: [makeOrg("acme/zeta", "Acme"), makeOrg("bolt/alpha", "Bolt")],
      activeOrgSlug: "acme/zeta",
    });
    render(<IdentityMenu />);
    await openByClick();
    const rows = screen
      .getAllByTestId(/^org-switcher-row-/)
      .map((r) => r.getAttribute("data-testid"));
    expect(rows).toEqual(["org-switcher-row-bolt/alpha", "org-switcher-row-acme/zeta"]);
  });

  it("the current repo carries an accent dot and 'this window', with no fill", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    const acme = screen.getByTestId(`org-switcher-row-${ACME}`);
    const bolt = screen.getByTestId(`org-switcher-row-${BOLT}`);
    expect(acme).toHaveTextContent(/^widgetsthis window$/);
    expect(bolt).not.toHaveTextContent("this window");
    const dots = screen.getAllByTestId("org-switcher-current-dot");
    expect(dots).toHaveLength(1);
    expect(dots[0].className).toContain("bg-ring");
    expect(acme.parentElement).toContainElement(dots[0]);
    // A mark, not a selection: no resting wash and no trailing check.
    expect(acme.className).not.toContain("bg-foreground/[0.05]");
    expect(acme.querySelector("svg.lucide-check")).toBeNull();
    expect(acme).not.toHaveTextContent("Read-only");
  });

  it("the CodeSense docs are never listed, enabled or disabled, and don't count toward Disable", async () => {
    resetStores({
      orgs: [makeOrg(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_DISPLAY_NAME), makeOrg("o/a", "Acme")],
      activeOrgSlug: "o/a",
    });
    useOrgStore.setState({ disabledOrgSlugs: [CODESENSE_DOCS_SLUG] });
    render(<IdentityMenu />);
    await openByClick();
    expect(screen.getAllByTestId(/^org-switcher-row-/)).toHaveLength(1);
    expect(screen.queryByTestId(`org-switcher-row-${CODESENSE_DOCS_SLUG}`)).toBeNull();
    expect(screen.queryByTestId(`org-switcher-enable-${CODESENSE_DOCS_SLUG}`)).toBeNull();
    expect(screen.queryByRole("group", { name: "Disabled" })).toBeNull();
    expect(within(menu()).queryByText(/CodeSense Docs|Read-only/)).toBeNull();
    // One repo of yours and the docs: nothing to disable.
    expect(screen.queryByTestId(/^org-switcher-disable-/)).toBeNull();
  });

  it("with the docs active, no row is checked and the menu still opens on your repos", async () => {
    resetStores({
      orgs: [
        makeOrg(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_DISPLAY_NAME),
        makeOrg("o/a", "Acme", [makeTeam("default")]),
        makeOrg("o/b", "Bolt"),
      ],
      activeOrgSlug: CODESENSE_DOCS_SLUG,
    });
    render(<IdentityMenu />);
    await openByClick();
    const rows = screen.getAllByTestId(/^org-switcher-row-/);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByTestId("org-switcher-current-dot")).toBeNull();
    expect(screen.queryByTestId("team-switcher-scratch-items")).toBeNull();
    expect(rows[0]).toHaveFocus();
  });

  it("disable / enable a context repo: its own Disable item, one click back", async () => {
    resetStores({ orgs: [makeOrg("o/a", "Acme"), makeOrg("o/b", "Bolt")], activeOrgSlug: "o/a" });
    render(<IdentityMenu />);
    await openByClick();
    const disable = screen.getByTestId("org-switcher-disable-o/b");
    expect(disable).toHaveAttribute("role", "menuitem");
    expect(disable).toHaveAccessibleName("Disable b");
    fireEvent.click(disable);
    expect(useOrgStore.getState().disabledOrgSlugs).toEqual(["o/b"]);
    const enable = screen.getByTestId("org-switcher-enable-o/b");
    expect(screen.getByRole("group", { name: "Disabled" })).toContainElement(enable);
    expect(enable).toHaveAccessibleName("Enable b");
    expect(enable).toHaveAttribute("title", "o/b");
    // The last enabled repo can't be disabled.
    expect(screen.queryByTestId("org-switcher-disable-o/a")).toBeNull();
    fireEvent.click(enable);
    expect(useOrgStore.getState().disabledOrgSlugs).toEqual([]);
  });

  it("switching context repo through the menu reaches the org store and closes the menu", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    fireEvent.click(screen.getByTestId(`org-switcher-row-${BOLT}`));
    expect(useOrgStore.getState().activeOrgSlug).toBe(BOLT);
    expect(useUiStore.getState().identityMenuOpen).toBe(false);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger()).toHaveTextContent(/^yard$/);
    expect(trigger()).toHaveAccessibleName(BOLT);
  });

  it("'Use my private items' names no team and still toggles the active team's switch", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    const row = screen.getByTestId("team-switcher-scratch-items");
    expect(row).toHaveTextContent(/^Use my private items$/);
    expect(row.getAttribute("title")).not.toContain("default");
    await vi.waitFor(() => expect(mockGetScratchTeamUse).toHaveBeenCalledWith(ACME, "default"));
    await vi.waitFor(() => expect(row).toHaveAttribute("aria-checked", "true"));
    await userEvent.click(row);
    expect(mockSetScratchTeamUse).toHaveBeenCalledWith(ACME, "default", false);
    await vi.waitFor(() => expect(row).toHaveAttribute("aria-checked", "false"));
    // Toggles in place: the menu stays open.
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("You and app rows open their tabs (same openers the old title-bar buttons used)", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    const cases: [string, () => void][] = [
      ["identity-menu-private", () => expect(mockOpenScratchSpace).toHaveBeenCalled()],
      ["identity-menu-foreman", () => expect(mockOpenForeman).toHaveBeenCalled()],
      ["identity-menu-agents", () => expect(mockOpenAgents).toHaveBeenCalled()],
      ["identity-menu-setup", () => expect(mockOpenSetup).toHaveBeenCalledWith({ resume: true })],
      ["identity-menu-routines", () => expect(mockOpenRoutines).toHaveBeenCalled()],
      ["identity-menu-machines", () => expect(mockOpenMachines).toHaveBeenCalled()],
      ["identity-menu-settings", () => expect(mockOpenAppSettings).toHaveBeenCalledWith("general")],
      [
        "identity-menu-shortcuts",
        () => expect(mockOpenAppSettings).toHaveBeenCalledWith("shortcuts"),
      ],
      ["identity-menu-docs", () => expect(mockOpenDocs).toHaveBeenCalledOnce()],
    ];
    for (const [testId, assert] of cases) {
      await openByClick();
      fireEvent.click(screen.getByTestId(testId));
      assert();
      expect(useUiStore.getState().identityMenuOpen).toBe(false);
    }
    // User-facing word is "Private", never "scratch".
    await openByClick();
    expect(screen.getByTestId("identity-menu-private")).toHaveTextContent("PrivateOnly you see it");
    expect(screen.getByTestId("identity-menu-docs")).toHaveTextContent("CodeSense documentation");
  });

  it("Foreman row shows an unread dot only while its mail waits and no Foreman is live", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    expect(screen.getByTestId("identity-menu-foreman")).toHaveTextContent("Foreman");
    expect(screen.queryByTestId("identity-menu-foreman-dot")).toBeNull();
    fireEvent.click(screen.getByTestId("identity-menu-foreman"));
    mockForemanMail.mockReturnValue(true);
    await openByClick();
    expect(screen.getByTestId("identity-menu-foreman-dot")).toBeInTheDocument();
    expect(screen.getByTestId("identity-menu-foreman")).toHaveAccessibleName(
      "Foreman — mail waiting",
    );
    mockForemanMail.mockReturnValue(false);
  });

  it("SW-OC-16: Connect picks a folder, confirms inline with the exact copy, then connects and closes", async () => {
    mockPickFolder.mockResolvedValue("/Users/me/acme-context");
    mockAttach.mockResolvedValue({
      org_slug: "acme/context",
      org_root: "/Users/me/acme-context",
      clone_outcome: "attached",
      loaded_org: {
        org: {
          ...makeOrg("acme/context", "Acme context", [makeTeam("core")]),
          org_root: "/Users/me/acme-context",
        },
      },
    });
    resetStores({
      orgs: [makeOrg(CODESENSE_DOCS_SLUG, CODESENSE_DOCS_DISPLAY_NAME)],
      activeOrgSlug: CODESENSE_DOCS_SLUG,
    });
    useUiStore.setState({ orgSwitcherOpen: true });
    render(<IdentityMenu />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("context-repo-connect"));
    });
    const confirm = await screen.findByTestId("context-repo-connect-confirm");
    expect(confirm).toHaveTextContent("Connect acme-context?");
    expect(confirm).toHaveTextContent(
      "CodeSense will read and write files in /Users/me/acme-context. It won't run git — you or your agents do.",
    );
    expect(mockAttach).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId("context-repo-connect-submit"));
    });
    await waitFor(() => expect(useOrgStore.getState().activeOrgSlug).toBe("acme/context"));
    expect(mockAttach).toHaveBeenCalledWith("/Users/me/acme-context");
    expect(useUiStore.getState().orgSwitcherOpen).toBe(false);
  });
});

describe("IdentityMenu — keyboard", () => {
  it("⌘⇧G opens the menu on the repo you're in; the same chord again closes it", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    const run = (id: string) => act(() => SHORTCUT_ACTIONS.find((a) => a.id === id)!.run());
    expect(SHORTCUT_ACTIONS.some((a) => a.id === "nav.switch-team")).toBe(false);

    run("nav.switch-org");
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId(`org-switcher-row-${ACME}`)).toHaveFocus());

    run("nav.switch-org");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("the team switcher flag (kept for callers that still set it) opens on the repo section", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    act(() => useUiStore.getState().setTeamSwitcherOpen(true));
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId(`org-switcher-row-${ACME}`)).toHaveFocus());
    expect(screen.queryByTestId(/^team-switcher-row-/)).toBeNull();
  });

  it("arrows roam every section (wrapping), Home/End jump, typing jumps, Esc closes", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    const user = userEvent.setup();
    expect(screen.getByTestId(`org-switcher-row-${ACME}`)).toHaveFocus();
    // Each row's Disable action is its own stop, right after the row.
    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId(`org-switcher-disable-${ACME}`)).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId(`org-switcher-row-${BOLT}`)).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    // Wraps from the first row to the last.
    expect(screen.getByTestId("identity-menu-docs")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(screen.getByTestId(`org-switcher-row-${ACME}`)).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByTestId("identity-menu-docs")).toHaveFocus();
    // Type-ahead matches the repo name a row shows; Enter switches to it.
    await user.keyboard("ya");
    expect(screen.getByTestId(`org-switcher-row-${BOLT}`)).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(useOrgStore.getState().activeOrgSlug).toBe(BOLT);

    await openByClick();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(useUiStore.getState().identityMenuOpen).toBe(false);
  });
});

describe("IdentityMenu — no machine lens", () => {
  it("has no Machine section and no machine switch, even with remote machines; Machines stays a row", async () => {
    installMachinesBackend("demo");
    resetStores({
      orgs: [makeOrg("solo", "Solo", [makeTeam("default")])],
      activeOrgSlug: "solo",
      activeTeamName: "default",
    });
    render(<IdentityMenu />);
    await openByClick();
    expect(sectionIds()).toEqual(["context-repo", "you"]);
    expect(within(menu()).queryByText(/switch machine/i)).toBeNull();
    expect(screen.getByTestId("identity-menu-machines")).toBeInTheDocument();
    expect(SHORTCUT_ACTIONS.some((a) => a.id === "nav.switch-machine")).toBe(false);
  });

  it("agents waiting on the team's listed (not hidden) machines count on the Machines row and light the dot", async () => {
    installMachinesBackend("demo");
    resetStores({
      orgs: [makeOrg("solo", "Solo", [makeTeam("default")])],
      activeOrgSlug: "solo",
      activeTeamName: "default",
    });
    render(<IdentityMenu />);
    await screen.findByTestId("identity-menu-attention");
    expect(trigger()).toHaveAccessibleName("solo · this Mac — 2 need you");
    await openByClick();
    expect(screen.getByTestId("identity-menu-machines-count")).toHaveTextContent("2 need you");
    expect(screen.getByTestId("identity-menu-machines")).toHaveAccessibleName(
      "Machines — 2 need you",
    );
  });
});

describe("IdentityMenu — the space switcher's look", () => {
  it("the trigger carries the active repo's mark beside its name, as a switcher chip", () => {
    seedEveryday();
    render(<IdentityMenu />);
    const mark = within(trigger()).getByTestId("context-repo-mark");
    // Initials from the name it shows ("widgets"), not the display name ("Acme").
    expect(mark).toHaveAttribute("data-initials", "WI");
    // The mark is decoration: the trigger's name stays the repo's.
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(trigger()).toHaveAccessibleName(ACME);
  });

  it("each repo row leads with its mark, yet type-ahead still matches the repo's name", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    const bolt = screen.getByTestId(`org-switcher-row-${BOLT}`);
    expect(within(bolt).getByTestId("context-repo-mark")).toHaveAttribute("data-initials", "YA");
    // Initials are generated content, so the row's text is just its name.
    expect(bolt).toHaveTextContent(/^yard$/);
    const user = userEvent.setup();
    await user.keyboard("y");
    expect(bolt).toHaveFocus();
  });

  it("the You group names you", async () => {
    seedEveryday();
    render(<IdentityMenu />);
    await openByClick();
    const you = menu().querySelector('[data-menu-section="you"]')!;
    expect(you).toHaveTextContent("Alice");
    expect(screen.getByRole("group", { name: "You" })).toContainElement(
      screen.getByTestId("identity-menu-private"),
    );
  });
});
