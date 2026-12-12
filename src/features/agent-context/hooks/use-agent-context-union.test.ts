// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentContextView } from "@/tauri/commands";

import type { PivotAgent } from "./use-agent-context";
import { useAgentContextUnion } from "./use-agent-context-union";

const agentContextPreview = vi.fn<(key: string, repo?: string) => Promise<AgentContextView>>();
vi.mock("@/tauri/commands", () => ({
  agentContextPreview: (key: string, repo?: string) => agentContextPreview(key, repo),
}));

type Listener = (event: { payload: unknown }) => void;
const listeners: Record<string, Listener[]> = {};
function emit(event: string, payload: unknown) {
  for (const cb of listeners[event] ?? []) cb({ payload });
}
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: vi.fn(async (event: string, _scope: string, cb: Listener) => {
    (listeners[event] ??= []).push(cb);
    return () => {};
  }),
}));

const agentsState: { rows: unknown[] | null } = { rows: [] };
vi.mock("@/features/agents/stores/agents-store", () => ({
  useAgentsStore: (sel: (s: typeof agentsState) => unknown) => sel(agentsState),
}));

/** An agent handle; built, not written out, so secret scanners do not read `key: "…"` as an API key. */
const agentKey = (name: string) => `alderco/default/${name}`;
const BARB: PivotAgent = { key: agentKey("barb"), name: "Barb", avatar: null, revision: 3 };
const BUBBLES: PivotAgent = {
  key: agentKey("bubbles"),
  name: "Bubbles",
  avatar: null,
  revision: 3,
};

function view(agent: PivotAgent, paths: string[], revision = agent.revision!): AgentContextView {
  return {
    key: agent.key,
    name: agent.name,
    revision,
    context: null,
    runtime_default: [],
    startup: [],
    repo_overrides: [],
    repo: null,
    defaulted: false,
    entries: [],
    roots: [{ tier: { kind: "team", org: "alderco", team: "default" }, path: "/c" }],
    files: paths.map((p) => ({ destination: p, logical: p, bytes: 1, root: 0 })),
    truncated: false,
    totals: { files: paths.length, bytes: paths.length },
    warnings: [],
  };
}

const AGENTS = [BARB, BUBBLES];

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(listeners)) delete listeners[k];
  agentsState.rows = [];
  agentContextPreview.mockImplementation(async (key) =>
    key === BARB.key ? view(BARB, ["CLAUDE.md", "a.md"]) : view(BUBBLES, ["CLAUDE.md", "b.md"]),
  );
});

describe("useAgentContextUnion", () => {
  it("resolves every agent once and unions them: a file in two sets is one in", async () => {
    const { result } = renderHook(() => useAgentContextUnion(AGENTS, true));
    expect(result.current.membership).toBeNull();
    expect(result.current.resolving).toBe(true);
    await waitFor(() => expect(result.current.membership).not.toBeNull());
    expect(agentContextPreview).toHaveBeenCalledTimes(2);
    const m = result.current.membership!;
    expect(m("CLAUDE.md").state).toBe("in");
    expect(m("a.md").state).toBe("in");
    expect(m("b.md").state).toBe("in");
    expect(m("hydrated.md").state).toBe("out");
    expect(result.current.failed).toBe(false);
  });

  it("holds no membership while the agent list has not landed", () => {
    agentsState.rows = null;
    const { result } = renderHook(() => useAgentContextUnion([], true));
    expect(result.current).toMatchObject({ membership: null, resolving: true });
  });

  it("reads nothing while it is not enabled", () => {
    renderHook(() => useAgentContextUnion(AGENTS, false));
    expect(agentContextPreview).not.toHaveBeenCalled();
  });

  it("holds no membership when one agent's preview fails: nothing hides on a guess", async () => {
    agentContextPreview.mockImplementation(async (key) => {
      if (key === BUBBLES.key) throw new Error("boom");
      return view(BARB, ["CLAUDE.md"]);
    });
    const { result } = renderHook(() => useAgentContextUnion(AGENTS, true));
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.membership).toBeNull();
    expect(result.current.resolving).toBe(false);
  });

  it("does not resolve the picked agent a second time (its pivot view stands in)", async () => {
    const pivot = view(BARB, ["pivot.md"]);
    const { result } = renderHook(() => useAgentContextUnion(AGENTS, true, pivot));
    await waitFor(() => expect(result.current.membership).not.toBeNull());
    expect(agentContextPreview.mock.calls.map(([key]) => key)).toEqual([BUBBLES.key]);
    expect(result.current.membership!("pivot.md").state).toBe("in");
  });

  it("reads a repo's set for the picked agent as no stand-in", async () => {
    const forRepo = { ...view(BARB, ["pivot.md"]), repo: "github.com/alderco/codesense" };
    const { result } = renderHook(() => useAgentContextUnion(AGENTS, true, forRepo));
    await waitFor(() => expect(result.current.membership).not.toBeNull());
    expect(agentContextPreview).toHaveBeenCalledTimes(2);
  });

  it("reads an agent again when its revision moves, and not before", async () => {
    const { result, rerender } = renderHook(({ agents }) => useAgentContextUnion(agents, true), {
      initialProps: { agents: AGENTS },
    });
    await waitFor(() => expect(result.current.membership).not.toBeNull());
    rerender({ agents: [...AGENTS] });
    expect(agentContextPreview).toHaveBeenCalledTimes(2);
    agentContextPreview.mockImplementation(async (key) =>
      key === BARB.key ? view(BARB, ["CLAUDE.md", "moved.md"], 4) : view(BUBBLES, ["b.md"]),
    );
    rerender({ agents: [{ ...BARB, revision: 4 }, BUBBLES] });
    await waitFor(() => expect(result.current.membership!("moved.md").state).toBe("in"));
    expect(agentContextPreview).toHaveBeenCalledTimes(3);
  });

  it("reads again on an agent change and on a context file change", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { result } = renderHook(() => useAgentContextUnion(AGENTS, true));
      await waitFor(() => expect(result.current.membership).not.toBeNull());
      await waitFor(() => expect(listeners["agents:changed"]?.length).toBeGreaterThan(0));
      agentContextPreview.mockClear();
      act(() => emit("agents:changed", { key: BARB.key }));
      await waitFor(() => expect(agentContextPreview).toHaveBeenCalledTimes(1));
      expect(agentContextPreview.mock.calls[0]![0]).toBe(BARB.key);
      agentContextPreview.mockClear();
      await waitFor(() => expect(listeners["context-file-change"]?.length).toBeGreaterThan(0));
      act(() => emit("context-file-change", { file_path: "/c/CLAUDE.md" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
      await waitFor(() => expect(agentContextPreview).toHaveBeenCalledTimes(2));
    } finally {
      vi.useRealTimers();
    }
  });

  describe("under a burst of file changes", () => {
    const BLOSSOM: PivotAgent = { ...BARB, key: agentKey("blossom"), name: "Blossom" };
    const BUTTERCUP: PivotAgent = { ...BARB, key: agentKey("buttercup"), name: "Buttercup" };
    const FOUR = [BARB, BUBBLES, BLOSSOM, BUTTERCUP];

    /** Previews that settle only when the test says, counting how many run at once. */
    function heldPreviews() {
      const pending: Array<() => void> = [];
      const running = new Map<string, number>();
      const peak = { perAgent: 0, total: 0 };
      const calls = new Map<string, number>();
      agentContextPreview.mockImplementation((key) => {
        calls.set(key, (calls.get(key) ?? 0) + 1);
        running.set(key, (running.get(key) ?? 0) + 1);
        peak.perAgent = Math.max(peak.perAgent, running.get(key)!);
        peak.total = Math.max(
          peak.total,
          [...running.values()].reduce((a, b) => a + b, 0),
        );
        const agent = FOUR.find((a) => a.key === key)!;
        return new Promise<AgentContextView>((resolve) => {
          pending.push(() => {
            running.set(key, running.get(key)! - 1);
            resolve(view(agent, ["CLAUDE.md", "docs/a.md"]));
          });
        });
      });
      const settleAll = async () => {
        for (let round = 0; round < 20 && pending.length > 0; round++) {
          await act(async () => {
            for (const done of pending.splice(0)) done();
            await vi.advanceTimersByTimeAsync(0);
          });
        }
      };
      return { calls, peak, settleAll };
    }

    async function changeAndSettle(file_path: string) {
      act(() => emit("context-file-change", { file_path }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(400);
      });
    }

    it("keeps one preview in flight and one queued per agent, a few agents at a time", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const held = heldPreviews();
        const { result } = renderHook(() => useAgentContextUnion(FOUR, true));
        await held.settleAll();
        await waitFor(() => expect(result.current.membership).not.toBeNull());
        await waitFor(() => expect(listeners["context-file-change"]?.length).toBeGreaterThan(0));
        held.calls.clear();
        for (let i = 0; i < 6; i++) await changeAndSettle("/c/CLAUDE.md");
        await held.settleAll();
        expect(held.peak.perAgent).toBe(1);
        expect(held.peak.total).toBeLessThanOrEqual(2);
        for (const agent of FOUR) expect(held.calls.get(agent.key)).toBeLessThanOrEqual(2);
        expect(result.current.membership).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    it("ignores a change outside every agent's context", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const held = heldPreviews();
        const { result } = renderHook(() => useAgentContextUnion(FOUR, true));
        await held.settleAll();
        await waitFor(() => expect(result.current.membership).not.toBeNull());
        await waitFor(() => expect(listeners["context-file-change"]?.length).toBeGreaterThan(0));
        held.calls.clear();
        await changeAndSettle("/elsewhere/CLAUDE.md");
        await changeAndSettle("/c/hydrated.md");
        await held.settleAll();
        expect(held.calls.size).toBe(0);
        await changeAndSettle("/c/docs/a.md");
        await held.settleAll();
        expect(held.calls.size).toBe(FOUR.length);
      } finally {
        vi.useRealTimers();
      }
    });

    it("reads an agent again when a new file lands in one of its context folders", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        agentContextPreview.mockImplementation(async (key) => {
          const agent = FOUR.find((a) => a.key === key)!;
          const v = view(agent, ["CLAUDE.md"]);
          if (key !== BARB.key) return v;
          return {
            ...v,
            entries: [{ path: "docs", source: "context" as const, files: 0, bytes: 0 }],
          };
        });
        const { result } = renderHook(() => useAgentContextUnion(FOUR, true));
        await waitFor(() => expect(result.current.membership).not.toBeNull());
        await waitFor(() => expect(listeners["context-file-change"]?.length).toBeGreaterThan(0));
        agentContextPreview.mockClear();
        await changeAndSettle("/c/docs/new.md");
        await waitFor(() => expect(agentContextPreview).toHaveBeenCalledTimes(1));
        expect(agentContextPreview.mock.calls[0]![0]).toBe(BARB.key);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
