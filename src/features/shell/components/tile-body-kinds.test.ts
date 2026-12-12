// SPDX-License-Identifier: MIT
import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { tileBodyKinds } from "./tile-body-kinds";

vi.mock("@/features/viewer/components/diff-tile-body", () => ({ DiffTileBody: () => null }));
vi.mock("@/features/viewer/components/story-tile-body", () => ({ StoryTileBody: () => null }));
vi.mock("@/features/viewer/components/page-tile-body", () => ({ PageTileBody: () => null }));
const notes = vi.hoisted(() => ({ panelId: "" }));
vi.mock("../right-pane/builtin-panels", () => ({
  ScratchSlotBody: ({ panelId }: { panelId: string }) => {
    notes.panelId = panelId;
    return null;
  },
}));
vi.mock("../slots/dashboard-tile-body", () => ({
  DashboardTileBody: () => null,
  InboxTileBody: () => null,
}));

const bodyOf = (key: string) =>
  tileBodyKinds.filter((kind) => kind.matches(key)).map((k) => k.kind);

describe("tileBodyKinds", () => {
  it.each([
    ["dashboard:team:acme:alpha/board", "dashboard"],
    ["story-page:DEMO-63", "story"],
    ["diff:context:ctx-demo", "diff"],
    ["notes:scratch", "notes"],
    ["inbox:acme", "inbox"],
    ["agent:acme:alpha/dev", "agent"],
    ["page:settings", "page"],
  ])("renders %s as one %s body", (key, kind) => {
    expect(bodyOf(key)).toEqual([kind]);
  });

  it.each(["doc:acme:core/a.html", "doc:acme:core/a.md", "tab-1"])(
    "leaves %s to the host's own bodies",
    (key) => {
      expect(bodyOf(key)).toEqual([]);
    },
  );

  it("opens Notes under its tile's own panel id, so its reveals are its own", () => {
    const kind = tileBodyKinds.find((k) => k.kind === "notes")!;
    const context = { visible: true, reportLoading: () => {} };
    render(
      createElement(kind.Body, {
        tileKey: "notes:scratch",
        context,
        place: { orgRoot: "/home/me/code", team: null },
      }),
    );
    expect(notes.panelId).toBe("tile:notes:scratch");
  });

  it("gives Notes a column the tile's height, so its note scrolls inside the tile", () => {
    const kind = tileBodyKinds.find((k) => k.kind === "notes")!;
    const { container } = render(
      createElement(kind.Body, {
        tileKey: "notes:scratch",
        context: { visible: true, reportLoading: () => {} },
        place: { orgRoot: "/home/me/code", team: null },
      }),
    );
    // The panel's root is `flex-1 min-h-0`: it is bounded only inside a flex column.
    const column = container.firstElementChild as HTMLElement;
    expect(column.className.split(" ")).toEqual(
      expect.arrayContaining(["flex", "flex-col", "h-full", "min-h-0"]),
    );
  });
});
