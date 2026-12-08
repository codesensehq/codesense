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

const BARB: PivotAgent = { key: "alderco/default/barb", name: "Barb", avatar: null, revision: 3 };
const BUBBLES: PivotAgent = {
  key: "alderco/default/bubbles",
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
});
