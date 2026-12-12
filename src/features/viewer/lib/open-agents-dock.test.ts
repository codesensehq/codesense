// SPDX-License-Identifier: MIT
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/features/viewer/lib/focus-cascade", () => ({ revealCollapsedTerminal: vi.fn() }));
vi.mock("@/features/viewer/lib/agents-list-focus", () => ({ requestAgentsFocus: vi.fn() }));

import { useLeftNavViewStore } from "@/features/workspaces-nav/lib/left-nav-view";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { openAgentsDock } from "./open-agents-dock";

beforeEach(() => {
  useLeftNavViewStore.setState({ byProfile: {} });
  useViewerStore.setState({ workspacePanelCollapsed: true });
});

it("moves the list to the dock: a nav showing Agents goes to Workspaces", () => {
  useLeftNavViewStore.setState({ byProfile: { "": "agents" } });
  openAgentsDock("org:team");
  expect(useLeftNavViewStore.getState().byProfile[""]).toBe("workspaces");
  expect(useViewerStore.getState().workspacePanelCollapsed).toBe(false);
});

it("leaves a nav on another view where it is", () => {
  useLeftNavViewStore.setState({ byProfile: { "": "context" } });
  openAgentsDock("org:team");
  expect(useLeftNavViewStore.getState().byProfile[""]).toBe("context");
});
