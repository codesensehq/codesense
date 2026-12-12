// SPDX-License-Identifier: MIT
/**
 * An agent tile's one activity row in each state: Working with its age and what it does now;
 * "Waiting on you · ‹question›" with no Interrupt; "Waiting on you" with "Open its CLI", which
 * calls the tile's action without owning it; Crashed with Restart, and the composer's closed
 * line. Only the focused tile's row is a live region.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentSessionRow } from "@/tauri/commands";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";

const facts = vi.hoisted(() => ({
  mark: "thinking" as string | undefined,
  label: "Working · 2m",
  needs: null as string | null,
  question: null as string | null,
  progress: undefined as { phase: string; note?: string } | undefined,
}));
vi.mock("@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors", async (orig) => ({
  ...(await orig<
    typeof import("@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors")
  >()),
  useScopeMark: () => ({ mark: facts.mark, label: facts.label, words: facts.label }),
  useSessionProgress: () => facts.progress,
}));
// The host's needs-you set, this session's item in it.
vi.mock("@/features/weft/hooks/use-needs-you-set", () => ({
  useOpenItemOf: (sessionId: string) =>
    sessionId === "sid-dev"
      ? { kind: facts.needs, question: facts.question }
      : { kind: null, question: null },
}));
const actions = vi.hoisted(() => ({ openAgentCli: vi.fn(), restartCrashedAgent: vi.fn() }));
vi.mock("../lib/agent-tile-actions", () => actions);

import { AgentActivityRow, CrashedComposer } from "./agent-activity-row";

const KEY = "agent:acme:default/dev";
const SID = "sid-dev";

function seed(status: AgentSessionRow["effectiveStatus"], question?: string) {
  useAgentListProjectionStore.setState({
    sessions: [{ handle: "dev", sessionId: SID, effectiveStatus: status } as AgentSessionRow],
  });
  useManagedSessionStore.setState({
    pendingAsks: question ? { a1: { sessionId: SID, question } as never } : {},
  });
}

const rows = () => screen.getAllByTestId("agent-activity-row");
const row = () => screen.getByTestId("agent-activity-row");
const words = () => row().querySelector(".ibx-ov-activity-words")!.textContent;

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(facts, {
    mark: "thinking",
    label: "Working · 2m",
    needs: null,
    question: null,
    progress: undefined,
  });
  seed("running");
});

describe("an agent tile's activity row", () => {
  it("reads Working with its age and what it is doing now, with no action", () => {
    facts.progress = { phase: "dev", note: "Editing the login form" };
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(rows()).toHaveLength(1);
    expect(row().dataset.state).toBe("working");
    expect(words()).toBe("Working · 2m · Editing the login form");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads Waiting on you with the set's question, and offers no Interrupt", () => {
    facts.mark = "question";
    facts.label = "Waiting on you · 1m";
    facts.needs = "question";
    facts.question = "pins per window or per group?";
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(rows()).toHaveLength(1);
    expect(row().dataset.state).toBe("waiting");
    expect(words()).toBe("Waiting on you · pins per window or per group?");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads Waiting on you on a question item that carries no text", () => {
    facts.needs = "question";
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(row().dataset.state).toBe("waiting");
    expect(words()).toBe("Waiting on you");
  });

  it("reads only the needs-you set: an open question outside it leaves the row Working", () => {
    seed("awaiting-answer", "Which database should I use?");
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(row().dataset.state).toBe("working");
    expect(words()).toBe("Working · 2m");
  });

  it.each([
    ["question", "Waiting on you · 1m", "Waiting on you"],
    ["permission", "Needs approval · 1m", "Waiting on you"],
  ])("on a %s item titles the row in the row's own words", (kind, label, said) => {
    facts.label = label;
    facts.needs = kind;
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    const span = row().querySelector(".ibx-ov-activity-words")!;
    expect(span.textContent).toBe(said);
    expect(span.getAttribute("title")).toBe(said);
  });

  it.each(["capped", "merge"])("on a %s item keeps the mark's words, with no action", (kind) => {
    facts.label = "Paused at its cap";
    facts.needs = kind;
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(row().dataset.state).toBe("working");
    expect(words()).toBe("Paused at its cap");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers Answer on a waiting row where the question is answered outside the chat", () => {
    facts.needs = "question";
    facts.question = "pins per window or per group?";
    const onAnswer = vi.fn();
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} onAnswer={onAnswer} />);
    expect(words()).toBe("Waiting on you · pins per window or per group?");
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(onAnswer).toHaveBeenCalledOnce();
  });

  it("opens the CLI through the row's own action where one is given", () => {
    facts.needs = "permission";
    const onOpenCli = vi.fn();
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} onOpenCli={onOpenCli} />);
    fireEvent.click(screen.getByRole("button", { name: "Open its CLI" }));
    expect(onOpenCli).toHaveBeenCalledOnce();
    expect(actions.openAgentCli).not.toHaveBeenCalled();
  });

  it("reads Waiting on you on a permission ask, and Open its CLI calls the tile's action", () => {
    facts.mark = "permission";
    facts.label = "Needs approval · 1m";
    facts.needs = "permission";
    seed("paused");
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(rows()).toHaveLength(1);
    expect(row().dataset.state).toBe("input-needed");
    expect(words()).toContain("Waiting on you");
    fireEvent.click(screen.getByRole("button", { name: "Open its CLI" }));
    expect(actions.openAgentCli).toHaveBeenCalledWith(KEY);
  });

  it("leaves the ask to a permission card shown above the chat: no Waiting on you, no Open its CLI", () => {
    facts.mark = "permission";
    facts.label = "Needs approval · 1m";
    facts.needs = "permission";
    seed("paused");
    const view = render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} cardShown />);
    expect(rows()).toHaveLength(1);
    expect(row().dataset.state).toBe("working");
    expect(words()).not.toContain("Waiting on you");
    expect(screen.queryByRole("button", { name: "Open its CLI" })).toBeNull();
    // The card goes and the row asks again.
    view.rerender(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(row().dataset.state).toBe("input-needed");
    expect(screen.getByRole("button", { name: "Open its CLI" })).toBeInTheDocument();
  });

  it("reads Crashed with Restart, which restarts this agent", () => {
    facts.mark = "crashed";
    facts.label = "Crashed · exit 137 · 5m";
    seed("crashed");
    render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(row().dataset.state).toBe("crashed");
    expect(words()).toContain("Crashed · exit 137 · 5m");
    fireEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(actions.restartCrashedAgent).toHaveBeenCalledWith(SID);
  });

  it("is a polite live region only in the focused tile", () => {
    const view = render(<AgentActivityRow tileKey={KEY} sessionId={SID} live={false} />);
    expect(row().getAttribute("role")).toBeNull();
    expect(row().getAttribute("aria-live")).toBeNull();
    view.rerender(<AgentActivityRow tileKey={KEY} sessionId={SID} live />);
    expect(row().getAttribute("role")).toBe("status");
    expect(row().getAttribute("aria-live")).toBe("polite");
  });

  it("names the way back in a crashed agent's closed composer", () => {
    render(<CrashedComposer name="Dev" />);
    expect(screen.getByTestId("agent-composer-closed").textContent).toBe(
      "Dev crashed: Restart to continue",
    );
  });
});
