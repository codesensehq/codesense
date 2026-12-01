// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  close: vi.fn(),
  replace: vi.fn(),
  openUrl: vi.fn(async () => {}),
}));
vi.mock("../lib/tile-key-actions", () => ({ closeKeyInTiles: spies.close }));
vi.mock("../lib/tile-key-replace", () => ({ replaceKeyInTiles: spies.replace }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: spies.openUrl }));
vi.mock("../lib/diff-gone", async (orig) => ({
  ...(await orig<typeof import("../lib/diff-gone")>()),
  useMergedPr: () => ({ number: 553, url: "https://github.com/acme/app/pull/553" }),
}));

import { DiffGoneBody, DiffGoneTile } from "./diff-gone-body";
import { DiffWorktreesContext, type DiffWorktreeRow } from "./tile-tab-faces";

const OTHER: DiffWorktreeRow = {
  kind: "source",
  id: "feat-pins-2",
  branch: "feat/pins-2",
  files: 3,
  path: "/w/feat-pins-2",
  repo: { kind: "local", cwd: "/w/feat-pins-2" },
};

const props = (over = {}) => ({
  pr: { number: 553, url: "https://github.com/acme/app/pull/553" } as {
    number: number;
    url: string | null;
  } | null,
  others: [OTHER] as readonly DiffWorktreeRow[],
  onShowPr: vi.fn(),
  onPick: vi.fn(),
  onRemove: vi.fn(),
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("DiffGoneBody", () => {
  it("says the worktree is gone and where its story merged, with its three actions", () => {
    render(<DiffGoneBody {...props()} />);
    const body = screen.getByRole("group", { name: "This worktree is gone" });
    expect(body.getAttribute("data-tile-problem")).toBe("diff-gone");
    expect(screen.getByTestId("tile-problem-headline").textContent).toBe("This worktree is gone");
    expect(screen.getByTestId("diff-gone-merged").textContent).toBe("Its story merged in #553.");
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Show the PR",
      "Show another worktree",
      "Remove",
    ]);
  });

  it("drops the merged line and Show the PR when the story didn't merge", () => {
    render(<DiffGoneBody {...props({ pr: null })} />);
    expect(screen.queryByTestId("diff-gone-merged")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show the PR" })).toBeNull();
  });

  it("keeps the merged line but no Show the PR when the PR has no link", () => {
    render(<DiffGoneBody {...props({ pr: { number: 553, url: null } })} />);
    expect(screen.getByTestId("diff-gone-merged").textContent).toBe("Its story merged in #553.");
    expect(screen.queryByRole("button", { name: "Show the PR" })).toBeNull();
  });

  it("dims Show another worktree with why when the story has no other", () => {
    render(<DiffGoneBody {...props({ others: [] })} />);
    const pick = screen.getByRole("button", { name: "Show another worktree" });
    expect(pick.getAttribute("aria-disabled")).toBe("true");
    expect(pick.getAttribute("title")).toBe("The story has no other worktree.");
  });

  it("runs Show the PR and Remove", () => {
    const p = props();
    render(<DiffGoneBody {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Show the PR" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(p.onShowPr).toHaveBeenCalledTimes(1);
    expect(p.onRemove).toHaveBeenCalledTimes(1);
  });
});

describe("DiffGoneTile", () => {
  const tile = () =>
    render(
      <DiffWorktreesContext.Provider value={[OTHER]}>
        <DiffGoneTile tileKey="diff:source:feat-pins" teamKey="acme:delivery" storyId="418" />
      </DiffWorktreesContext.Provider>,
    );

  it("Remove closes this tile only", () => {
    tile();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(spies.close).toHaveBeenCalledWith("acme:delivery", "diff:source:feat-pins");
    expect(spies.replace).not.toHaveBeenCalled();
  });

  it("Show the PR opens the merged PR", async () => {
    tile();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show the PR" }));
    });
    expect(spies.openUrl).toHaveBeenCalledWith("https://github.com/acme/app/pull/553");
  });

  it("Show another worktree puts the picked worktree's diff in this tile's place", async () => {
    tile();
    const trigger = screen.getByRole("button", { name: "Show another worktree" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /feat\/pins-2/ }));
    expect(spies.replace).toHaveBeenCalledWith(
      "acme:delivery",
      "diff:source:feat-pins",
      "diff:source:feat-pins-2",
    );
  });
});
