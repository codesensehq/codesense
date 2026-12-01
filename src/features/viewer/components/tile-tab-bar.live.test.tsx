// SPDX-License-Identifier: MIT
/**
 * A tab whose words change on its own (an agent's model, folder and what it is doing now) adds
 * them to its tooltip and accessible name through its live detail (`tile-tab-live.ts`), and a
 * detail for a tab of another bar changes nothing here. A tab that joins the bar behind the
 * shown one has arrived until it is shown; what the bar held when it mounted has not.
 */
import { act, render, renderHook, screen } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import { resetTileTabLiveForTests, setTileTabDetail, useTabArrived } from "../lib/tile-tab-live";
import { TileTabBar, type TileTab } from "./tile-tab-bar";

const AGENT: TileTab = { key: "agent:acme:core/dev", kind: "agent", name: "dev" };
const QA: TileTab = { key: "agent:acme:core/qa", kind: "agent", name: "qa" };
const DOC: TileTab = {
  key: "doc:acme:core/a.md",
  kind: "file",
  name: "a.md",
  fullName: "a.md · core",
};

let commits = 0;
const barOf = (tabs: TileTab[], activeKey = tabs[0].key) => (
  <Profiler id="bar" onRender={() => void commits++}>
    <TooltipProvider>
      <TileTabBar tabs={tabs} activeKey={activeKey} onSelect={vi.fn()} onClose={vi.fn()} />
    </TooltipProvider>
  </Profiler>
);

const arrived = (key: string) => renderHook(() => useTabArrived(key)).result.current;

beforeEach(() => {
  commits = 0;
  resetTileTabLiveForTests();
});

describe("a tab's live detail", () => {
  it("follows the tab's name in its tooltip and accessible name while it is set", () => {
    render(barOf([AGENT, DOC]));
    act(() => setTileTabDetail(AGENT.key, "Opus 5.5 · ~/core · Running tests"));
    const tab = screen.getByRole("tab", { name: "dev · Opus 5.5 · ~/core · Running tests" });
    expect(tab.getAttribute("title")).toBe("dev · Opus 5.5 · ~/core · Running tests");
    act(() => setTileTabDetail(AGENT.key, null));
    expect(screen.getByRole("tab", { name: "dev" }).getAttribute("title")).toBe("dev");
  });

  it("leaves a tab with none on its full name", () => {
    render(barOf([DOC]));
    expect(screen.getByRole("tab", { name: "a.md · core" }).getAttribute("title")).toBe(
      "a.md · core",
    );
  });

  it("for a tab not in this bar commits nothing here", () => {
    render(barOf([AGENT, DOC]));
    commits = 0;
    act(() => setTileTabDetail(QA.key, "Thinking"));
    expect(commits).toBe(0);
  });
});

describe("a tab's arrival", () => {
  it("a tab that joins behind the shown one has arrived until it is shown", () => {
    const view = render(barOf([DOC]));
    view.rerender(barOf([DOC, AGENT], DOC.key));
    expect(arrived(AGENT.key)).toBe(true);
    view.rerender(barOf([DOC, AGENT], AGENT.key));
    expect(arrived(AGENT.key)).toBe(false);
  });

  it("a tab that joins shown has not arrived", () => {
    const view = render(barOf([DOC]));
    view.rerender(barOf([DOC, AGENT], AGENT.key));
    expect(arrived(AGENT.key)).toBe(false);
  });

  it("the tabs a bar holds when it mounts have not arrived", () => {
    render(barOf([DOC, AGENT, QA], DOC.key));
    expect(arrived(AGENT.key)).toBe(false);
    expect(arrived(QA.key)).toBe(false);
  });
});
