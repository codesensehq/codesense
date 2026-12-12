// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { MOCK_ORG_SLUG } from "@/app/mock/fixtures";
import { TitleBar } from "@/features/shell/components/title-bar";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { attachRightPaneHost } from "@/test/right-pane-host";

import { TeamWorkspaceView } from "./team-workspace-view";

// The notice reads the team's machines; here it stands for itself, so its place is what is read.
vi.mock("@/features/machines/components/terminal-servers-notice", () => ({
  TerminalServersTitleBarNotice: () => <span data-testid="terminal-servers-notice" />,
  TerminalServersBrokenNotice: () => <span data-testid="terminal-servers-notice" />,
}));

const TEAM = `${MOCK_ORG_SLUG}:default`;

const inNavBar = (testId: string) =>
  !!screen.getByTestId("nav-window-bar").querySelector(`[data-testid="${testId}"]`);
const inNavFoot = (testId: string) =>
  !!screen.getByTestId("nav-foot").querySelector(`[data-testid="${testId}"]`);

/**
 * Frame 9: with main a slot there is no app-wide top bar. Each item today's row held, and where
 * it lives now. Party's chip and the nav row's ◉ count are the workspace header's and the nav
 * list's own tests; the console's CLI controls stay in the row, which console mode keeps.
 */
const FRAME_9: readonly [item: string, home: () => boolean][] = [
  ["the app-wide row itself is gone", () => screen.queryByTestId("title-bar") === null],
  ["the org switcher is in the nav header", () => inNavBar("identity-menu-trigger")],
  // The Inbox is an app, opened as a tile from a + menu: the nav has no Inbox entry.
  ["the nav header has no Inbox entry", () => !inNavBar("window-bar-inbox")],
  [
    "the nav header leads the nav",
    () => screen.getByTestId("nav-window-bar").previousElementSibling === null,
  ],
  ["the status line is at the nav's foot", () => inNavFoot("status-line")],
  [
    "the broken-terminal-servers notice is at the nav's foot",
    () => inNavFoot("terminal-servers-notice"),
  ],
  ['the "1 tab" file-area button is gone', () => screen.queryByTestId("file-area-show") === null],
];

describe("TeamWorkspaceView with no app-wide top bar (frame 9)", () => {
  let releaseHost: () => void = () => {};
  beforeEach(() => {
    releaseHost = attachRightPaneHost(TEAM);
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    installMockBackend();
    useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
    useViewerStore.setState({
      openedTeams: [TEAM],
      terminalLayout: {
        ...useViewerStore.getState().terminalLayout,
        bottomSlot: true,
        mainSlot: true,
      },
      navCollapsed: {},
    });
  });

  afterEach(() => {
    cleanup();
    releaseHost();
    useViewerStore.setState({
      layoutMode: null,
      navCollapsed: {},
      terminalLayout: {
        ...useViewerStore.getState().terminalLayout,
        bottomSlot: false,
        mainSlot: false,
      },
    });
    useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  const mount = () =>
    render(
      <TooltipProvider>
        <TitleBar />
        <TeamWorkspaceView teamKey={TEAM} />
      </TooltipProvider>,
    );

  it("puts every item of today's top row in its frame 9 home", async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId("nav-window-bar")).toBeTruthy());
    act(() => void postStatusLine({ text: "Saved the layout", kind: "info" }));
    const missing = FRAME_9.filter(([, home]) => !home()).map(([item]) => item);
    expect(missing).toEqual([]);
  });

  it("draws no row while the nav is collapsed either: the nav's header and foot fold with it", async () => {
    useViewerStore.setState({ navCollapsed: { [TEAM]: true } });
    mount();
    await waitFor(() => expect(screen.getByTestId("nav-window-bar")).toBeTruthy());
    expect(screen.queryByTestId("title-bar")).toBeNull();
    // Folded with the nav: no width, out of the tab order.
    const nav = screen.getByRole("navigation", { name: "Context repo", hidden: true });
    expect(nav.hasAttribute("inert")).toBe(true);
    expect(nav.style.width).toBe("0px");
  });
});
