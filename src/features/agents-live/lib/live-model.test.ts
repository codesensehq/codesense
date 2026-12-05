// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import type { AgentSessionRow } from "@/tauri/commands";

import { costTextOf, costTotals, liveTrees, UNPRICED, type LiveCosts } from "./live-model";

const node = (handle: string, children: AgentTreeNode[] = []): AgentTreeNode =>
  ({
    row: { handle, sessionId: `s-${handle}`, id: `s-${handle}` } as AgentSessionRow,
    story: null,
    workspace: null,
    children,
  }) as AgentTreeNode;

describe("costTextOf", () => {
  it("shows a priced session's cost to the cent", () => {
    expect(costTextOf({ costUsd: 2.054 })).toBe("$2.05");
    expect(costTextOf({ costUsd: 0.4 })).toBe("$0.40");
  });

  it("shows a dash, never $0.00, when there is no row or no price", () => {
    expect(costTextOf(undefined)).toBe(UNPRICED);
    expect(costTextOf({ costUsd: null, unpricedModels: ["x"] })).toBe(UNPRICED);
    expect(UNPRICED).toBe("—");
  });

  it("keeps a priced zero as a real $0.00", () => {
    expect(costTextOf({ costUsd: 0 })).toBe("$0.00");
  });
});

describe("costTotals", () => {
  const costs: LiveCosts = { a: { costUsd: 1.5 }, b: { costUsd: null }, c: { costUsd: 0.25 } };

  it("sums priced sessions only and counts the rest apart", () => {
    expect(costTotals(["a", "b", "c", "none"], costs)).toEqual({
      usd: 1.75,
      priced: 2,
      unpriced: 2,
    });
  });

  it("is empty for no sessions", () => {
    expect(costTotals([], costs)).toEqual({ usd: 0, priced: 0, unpriced: 0 });
  });
});

describe("liveTrees", () => {
  it("lists the open context repo's sessions only", () => {
    const trees = new Map([
      ["org/team", [node("mine", [node("seat")])]],
      ["org/other", [node("theirs")]],
    ]);
    const nodes = liveTrees(trees, "org/team");
    expect(nodes.map((n) => n.row.handle)).toEqual(["mine"]);
  });

  it("is empty for a context with no sessions", () => {
    expect(liveTrees(new Map(), "org/team")).toEqual([]);
  });
});
