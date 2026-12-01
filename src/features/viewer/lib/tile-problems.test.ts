// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { clockTime } from "@/features/machines/lib/machine-file-path";

import {
  agentTabMark,
  agentTileProblem,
  crashActions,
  crashDoingNow,
  crashReason,
  diffGoneCopy,
  offlineCaption,
  offlineHeadline,
  offlineStopReason,
  agentStopRule,
  stopItemRule,
  toldLine,
  viewProblemCopy,
} from "./tile-problems";

describe("the crash body's words", () => {
  it("says how it exited, with the agent's own reason when it gave one", () => {
    expect(crashReason({ code: 1, signal: null }, "out of memory in pnpm test")).toBe(
      "Exited with code 1: out of memory in pnpm test",
    );
    expect(crashReason({ code: 2, signal: null }, null)).toBe("Exited with code 2");
    expect(crashReason({ code: null, signal: "9" }, null)).toBe("Stopped by SIGKILL");
    expect(crashReason({ code: null, signal: null }, "  ")).toBe("Exited with an error");
    expect(crashReason(null, "the engine stopped")).toBe("Exited: the engine stopped");
  });

  it("names who was told and when", () => {
    const at = Date.UTC(2026, 11, 1, 14, 2);
    expect(toldLine("story-lead", at)).toBe(`story-lead was told at ${clockTime(at)}.`);
  });

  it("puts Ask first when a lead launched it, and Restart first when none did", () => {
    expect(crashActions("story-lead")).toEqual([
      { id: "ask", label: "Ask story-lead", primary: true },
      { id: "restart", label: "Restart", primary: false },
      { id: "open-cli", label: "Open CLI", primary: false },
      { id: "close", label: "Close tile", primary: false },
    ]);
    expect(crashActions(null)).toEqual([
      { id: "restart", label: "Restart", primary: true },
      { id: "open-cli", label: "Open CLI", primary: false },
      { id: "close", label: "Close tile", primary: false },
    ]);
  });

  it("reads the doing-now line", () => {
    expect(crashDoingNow("dev")).toBe("dev exited with an error");
  });
});

describe("the offline body's words", () => {
  it("says the machine is offline and the agent may still run there", () => {
    expect(offlineHeadline("studio")).toBe("studio is offline. It may still be running there.");
    expect(offlineCaption("dev", "studio")).toBe("dev on studio, offline");
    expect(offlineStopReason("studio")).toBe(
      "studio is offline: it can be stopped once it reconnects.",
    );
  });
});

describe("the ⋯ Stop… rule", () => {
  it("drops Stop… for a crashed agent, dims it with why while offline, and keeps it otherwise", () => {
    expect(stopItemRule({ kind: "crashed" })).toEqual({ shown: false });
    expect(stopItemRule({ kind: "offline", machine: "studio" })).toEqual({
      shown: true,
      disabled: true,
      reason: "studio is offline: it can be stopped once it reconnects.",
    });
    expect(stopItemRule({ kind: "running" })).toEqual({
      shown: true,
      disabled: false,
      reason: null,
    });
  });

  it("names an offline machine whose label is unknown as its machine", () => {
    expect(agentStopRule(true, null).reason).toBe(
      "Its machine is offline: it can be stopped once it reconnects.",
    );
    expect(agentStopRule(false, "studio")).toEqual({ shown: true, disabled: false, reason: null });
  });
});

describe("which problem an agent tile has", () => {
  const base = {
    alive: true,
    crashed: false,
    inboxState: "running" as const,
    machine: null,
  };

  it("is a crash when the agent crashed, even while its shell lives", () => {
    expect(agentTileProblem({ ...base, crashed: true })).toEqual({ kind: "crashed" });
  });

  it("is offline when its machine is, and offline wins over a crash it can't confirm", () => {
    expect(agentTileProblem({ ...base, inboxState: "offline", machine: "studio" })).toEqual({
      kind: "offline",
      machine: "studio",
    });
    expect(
      agentTileProblem({ ...base, crashed: true, inboxState: "offline", machine: "studio" }),
    ).toEqual({ kind: "offline", machine: "studio" });
  });

  it("names an unknown machine plainly", () => {
    expect(agentTileProblem({ ...base, inboxState: "offline", machine: null })).toEqual({
      kind: "offline",
      machine: "Its machine",
    });
  });

  it("is none for a running agent and for one that ended cleanly", () => {
    expect(agentTileProblem(base)).toBeNull();
    expect(agentTileProblem({ ...base, alive: false, inboxState: "exited" })).toBeNull();
  });
});

describe("the agent tab's mark", () => {
  it("is crashed for a crash, offline for an offline machine, and none otherwise", () => {
    expect(agentTabMark({ kind: "crashed" })).toBe("crashed");
    expect(agentTabMark({ kind: "offline", machine: "studio" })).toBe("offline");
    expect(agentTabMark(null)).toBeNull();
  });
});

describe("the view body's words", () => {
  it("says a view failed, with Reload only", () => {
    expect(viewProblemCopy({ kind: "failed", message: "frame crashed" })).toEqual({
      mark: "error",
      headline: "This view failed to load.",
      detail: "frame crashed",
      actions: ["reload"],
    });
  });

  it("says since when a view stopped updating, with Reload and Open source file", () => {
    const since = Date.UTC(2026, 11, 1, 14, 2);
    expect(viewProblemCopy({ kind: "stale", sinceMs: since })).toEqual({
      mark: "ready",
      headline: `Not updating since ${clockTime(since)}.`,
      detail: null,
      actions: ["reload", "open-source"],
    });
  });
});

describe("the diff-gone body's words", () => {
  it("says the worktree is gone, and where its story merged when it did", () => {
    expect(diffGoneCopy(553)).toEqual({
      headline: "This worktree is gone",
      merged: "Its story merged in #553.",
    });
    expect(diffGoneCopy(null)).toEqual({ headline: "This worktree is gone", merged: null });
  });
});
