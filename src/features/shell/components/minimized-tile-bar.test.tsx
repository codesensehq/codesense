// SPDX-License-Identifier: MIT
/**
 * The bottom bar's minimized chips name their group readably (SV-TW-331): the set name, else a
 * workspace group's label, else the front tab's face name; never a raw key such as `cw_…`.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/viewer/lib/agent-waiting", () => ({
  useWaitingAgentKeys: () => [],
}));
const acts = vi.hoisted(() => ({ restore: vi.fn(), close: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (orig) => ({
  ...(await orig<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  restoreMinimizedGroup: acts.restore,
  closeMinimizedGroup: acts.close,
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import type { MinimizedGroup } from "@/features/viewer/lib/tile-key-actions";
import {
  createNamedWorkspace,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { MinimizedTileBar } from "./minimized-tile-bar";

const TEAM = "acme:delivery";

const group = (over: Partial<MinimizedGroup>): MinimizedGroup =>
  ({
    kind: "tile",
    tileKey: "doc:acme:delivery/plan.md",
    tabs: [],
    minimized: true,
    ...over,
  }) as MinimizedGroup;

const chips = () =>
  [...screen.getByTestId("minimized-tile-bar").querySelectorAll("[data-minimized-chip]")].map((c) =>
    c.getAttribute("data-strip-label"),
  );

beforeEach(() => {
  resetNamedWorkspacesForTests();
  useViewerStore.setState({ workspaces: { [TEAM]: [] } } as never);
});

describe("MinimizedTileBar", () => {
  it("names a chip by its set name, else by its front tab's face, never by its key", () => {
    render(
      <TooltipProvider>
        <MinimizedTileBar
          scopeId={TEAM}
          groups={[
            group({
              tileKey: "doc:acme:delivery/plan.md",
              tabs: ["doc:acme:delivery/plan.md"],
              name: "Plans",
            }),
            group({ tileKey: "notes:scratch", tabs: ["notes:scratch"] }),
            group({ tileKey: "inbox:acme", tabs: ["inbox:acme", "notes:scratch"] }),
          ]}
        />
      </TooltipProvider>,
    );
    expect(chips()).toEqual(["Plans", "Notes", "Inbox"]);
    for (const label of chips()) expect(label).not.toMatch(/^cw_|^doc:|^notes:|^inbox:/);
  });

  it("names a workspace's group by the workspace's label, not its cw_ id", () => {
    const id = createNamedWorkspace({ name: "Cosmic Canyon", createdBy: "person" });
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id, kind: "named" } as Workspace] },
    } as never);
    render(
      <TooltipProvider>
        <MinimizedTileBar scopeId={TEAM} groups={[group({ tileKey: id, tabs: [id] })]} />
      </TooltipProvider>,
    );
    expect(chips()).toEqual(["Cosmic Canyon"]);
    expect(screen.getByRole("button", { name: /^Cosmic Canyon, minimized/ })).toBeTruthy();
  });
});
