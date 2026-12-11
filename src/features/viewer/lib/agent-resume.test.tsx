// SPDX-License-Identifier: MIT
/**
 * An agent tile while its agent comes back: "Reconnecting…" as the app starts, "Resuming" as a
 * workspace opens, over its last frame or its skeleton; the swap to content is one commit of
 * that tile, with no remount and no other tile's render.
 */
import { act, render, renderHook, screen } from "@testing-library/react";
import { Profiler } from "react";
import { create } from "zustand";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TileHost, type TileBodyContext } from "@/shared/tiling/tile-host";
import { bodyCounts, row } from "@/shared/tiling/tile-host.test-util";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { SessionListRow } from "@/tauri/commands";

import { useLaunchSheetStore } from "@/features/agents/lib/launch-sheet";

import {
  AgentMissingLine,
  AgentResumeLabel,
  UNKNOWN_AGENT_MS,
  useAgentResume,
  RESUME_LABELS,
  agentResumeOf,
  useResumeLoading,
  type AgentResume,
} from "./agent-resume";

vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);

const READY = {
  listed: true,
  hydrated: true,
  known: true,
  expired: false,
  running: true,
  attached: true,
  headless: false,
};

const LEAD_HANDLE = "_worker/acme/delivery/story-431";
const LEAD_KEY = "agent:acme:delivery/story-431";

describe("the resume state of an agent tile", () => {
  it("is Reconnecting… while the app starts: the session list or terminal layout unread", () => {
    expect(agentResumeOf({ ...READY, listed: false, running: false })).toBe("reconnecting");
    expect(agentResumeOf({ ...READY, hydrated: false, attached: false })).toBe("reconnecting");
  });

  it("is Resuming while a workspace opens: the agent runs, its terminal not in the layout yet", () => {
    expect(agentResumeOf({ ...READY, attached: false })).toBe("resuming");
  });

  it("is Resuming for an agent the read session list doesn't hold yet, then missing", () => {
    const unknown = { ...READY, known: false, running: false, attached: false };
    expect(agentResumeOf(unknown)).toBe("resuming");
    expect(agentResumeOf({ ...unknown, expired: true })).toBe("missing");
    // A row that arrives late clears it.
    expect(agentResumeOf({ ...READY, expired: true })).toBeNull();
  });

  it("is none once attached, for an agent not running, and for a headless one", () => {
    expect(agentResumeOf(READY)).toBeNull();
    expect(agentResumeOf({ ...READY, running: false, attached: false })).toBeNull();
    expect(agentResumeOf({ ...READY, attached: false, headless: true })).toBeNull();
  });

  it("says Resuming until the list is read and 10 s more pass with no row, then isn't running", () => {
    vi.useFakeTimers();
    try {
      useInboxSessionsStore.setState({ sessions: null });
      useViewerStore.setState((s) => ({ terminalLayout: { ...s.terminalLayout, hydrated: true } }));
      const { result } = renderHook(() =>
        useAgentResume(LEAD_KEY, { headless: false, running: "" }),
      );
      expect(result.current).toBe("reconnecting");
      act(() => useInboxSessionsStore.setState({ sessions: [] }));
      expect(result.current).toBe("resuming");
      act(() => void vi.advanceTimersByTime(UNKNOWN_AGENT_MS - 1));
      expect(result.current).toBe("resuming");
      act(() => void vi.advanceTimersByTime(1));
      expect(result.current).toBe("missing");
      act(() =>
        useInboxSessionsStore.setState({
          sessions: [{ handle: LEAD_HANDLE, sessionId: null, state: "exited" } as SessionListRow],
        }),
      );
      expect(result.current).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says which, as a status", () => {
    expect(RESUME_LABELS).toEqual({ reconnecting: "Reconnecting…", resuming: "Resuming" });
    render(<AgentResumeLabel resume="resuming" />);
    expect(screen.getByRole("status")).toHaveTextContent("Resuming");
  });
});

/** Each tile's resume state, as the test sets it. */
const useResume = create<{ of: Record<string, AgentResume> }>(() => ({ of: {} }));
const counts = bodyCounts();
const commits: Record<string, number> = {};

function ResumingBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const resume = useResume((s) => s.of[tileKey] ?? null);
  useResumeLoading(context, resume);
  return (
    <div data-testid={`body-${tileKey}`}>
      last lines of {tileKey}
      {resume && resume !== "missing" && <AgentResumeLabel resume={resume} />}
    </div>
  );
}
const renderBody = (key: string, context: TileBodyContext) => (
  <Profiler id={key} onRender={(id) => void (commits[id] = (commits[id] ?? 0) + 1)}>
    <ResumingBody tileKey={key} context={context} />
  </Profiler>
);
const renderSkeleton = (key: string) => <div data-tile-skeleton="agent">{key} skeleton</div>;
const wrapper = (key: string) => document.querySelector<HTMLElement>(`[data-tile-body="${key}"]`)!;

beforeEach(() => {
  counts.reset();
  for (const key of Object.keys(commits)) delete commits[key];
});

describe("an agent tile coming back in the tile host", () => {
  it("shows its skeleton and label, never a blank, then swaps once with no remount", () => {
    useResume.setState({ of: { "agent:a": "reconnecting", "agent:b": "reconnecting" } });
    render(
      <TileHost
        node={row("agent:a", "agent:b")}
        renderBody={renderBody}
        renderSkeleton={renderSkeleton}
        onSizesCommit={() => {}}
        renderProbe={counts.probe}
      />,
    );
    for (const key of ["agent:a", "agent:b"]) {
      expect(wrapper(key).querySelector('[data-tile-loading="skeleton"]')).toBeTruthy();
      expect(wrapper(key)).toHaveTextContent("Reconnecting…");
    }
    const node = screen.getByTestId("body-agent:a");
    for (const key of Object.keys(commits)) delete commits[key];
    counts.reset();

    act(() => useResume.setState({ of: { "agent:b": "reconnecting" } }));

    expect(commits["agent:a"]).toBe(1);
    expect(commits["agent:b"]).toBeUndefined();
    expect(counts.renders["agent:b"]).toBeUndefined();
    expect(screen.getByTestId("body-agent:a")).toBe(node);
    expect(wrapper("agent:a").querySelector("[data-tile-loading]")).toBeNull();
    expect(wrapper("agent:a")).not.toHaveTextContent("Reconnecting…");
  });

  it("over a body that was ready, Resuming shows on its last frame, greyed", () => {
    useResume.setState({ of: {} });
    render(
      <TileHost
        node={row("agent:a")}
        renderBody={renderBody}
        renderSkeleton={renderSkeleton}
        onSizesCommit={() => {}}
      />,
    );
    act(() => useResume.setState({ of: { "agent:a": "resuming" } }));
    const content = wrapper("agent:a").querySelector<HTMLElement>("[data-tile-content]")!;
    expect(content.dataset.tileLoading).toBe("last-frame");
    expect(content).toHaveTextContent("last lines of agent:a");
    expect(screen.getByRole("status")).toHaveTextContent("Resuming");
  });
});

describe("an agent that isn't running", () => {
  it("says so and offers Launch, which opens the launch sheet on its saved agent", () => {
    useLaunchSheetStore.setState({ request: null });
    render(<AgentMissingLine tileKey="agent:acme/web:core/lead" />);
    expect(screen.getByText("lead isn't running.")).toBeInTheDocument();
    act(() => screen.getByTestId("agent-missing-launch").click());
    expect(useLaunchSheetStore.getState().request).toEqual({
      teamKey: buildTeamKey("acme/web", "core"),
      agentKey: "acme/web/core/lead",
    });
  });
});
