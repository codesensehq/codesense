// SPDX-License-Identifier: MIT
/**
 * The Agents list beside the bottom slot shows the built-in list. When the org has chosen a dock
 * page, a line above the list says the page shows in the classic layout, so it never disappears
 * without a word; the built-in list, the default choice, needs no line.
 */
import { act, render, screen } from "@/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/features/viewer/components/agents-list", () => ({
  AgentsList: () => <div data-testid="agents-list" />,
}));

import { useDashboardProfileStore } from "@/features/dashboard/lib/dashboard-profile";
import { useOrgStore } from "@/shared/stores/org-store";
import type { DashboardProfile, DashboardSlotChoice } from "@/tauri/commands";

import { BottomAgentsDock } from "./bottom-agents-dock";

const profileWith = (dock: DashboardSlotChoice | undefined): DashboardProfile => ({
  id: "p",
  name: "Profile",
  posture: "default",
  slots: dock === undefined ? {} : { dock },
  cliLayout: "default",
  chrome: {},
});
const choose = (dock: DashboardSlotChoice | undefined) =>
  act(() =>
    useDashboardProfileStore.setState({ org: "acme", profile: profileWith(dock), warm: {} }),
  );
const line = () => screen.queryByRole("note");

beforeEach(() => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "core" });
});
afterEach(() => useDashboardProfileStore.setState({ org: null, profile: null, warm: {} }));

it("with the org's own dock page chosen, says above the list where it shows", () => {
  choose({ scope: "team", org: "acme", team: "core", id: "crew-board" });
  render(<BottomAgentsDock teamKey="acme:core" />);
  expect(line()).toHaveTextContent(
    "Not yet available: your org's dock page shows in the classic layout.",
  );
  expect(screen.getByTestId("agents-list")).toBeInTheDocument();
  // The line is above the list.
  expect(line()!.compareDocumentPosition(screen.getByTestId("agents-list"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

it("with no page chosen, the built-in list, or the native list, shows no line", () => {
  render(<BottomAgentsDock teamKey="acme:core" />);
  expect(line()).toBeNull();
  choose(undefined);
  expect(line()).toBeNull();
  choose({ scope: "built-in", org: "acme", id: "agent-list" });
  expect(line()).toBeNull();
  choose("native");
  expect(line()).toBeNull();
  choose({ scope: "team", org: "acme", team: "core", id: "crew-board" });
  expect(line()).not.toBeNull();
});
