// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("@/shared/lib/logger", () => ({ logger: { info: logs.info, warn: logs.warn } }));

import type { AgentTabResume, SessionListRow } from "@/tauri/commands";

import {
  RESTORE_CONCURRENCY,
  restoreAgentTabs,
  restoreTargets,
  startAgentFresh,
  useCantResume,
  type RestoreDeps,
} from "./agent-tab-restore";

beforeEach(() => {
  useCantResume.setState({ byHandle: {} });
  logs.info.mockClear();
});

const TEAM = "acme:core";
const keyOf = (name: string) => `agent:acme:core/${name}`;
const handleOf = (name: string) => `_worker/acme/core/${name}`;
const row = (name: string, state: SessionListRow["state"]) =>
  ({
    handle: handleOf(name),
    displayName: name,
    state,
    agent: `acme/core/${name}`,
  }) as SessionListRow;
const resumeOf = (name: string): AgentTabResume => ({
  handle: handleOf(name),
  binary: "claude",
  resumeArgs: ["--resume", `conv-${name}`],
  cwd: "/repo",
});

function deps(over: Partial<RestoreDeps> & { rows: SessionListRow[]; names: string[] }) {
  const { rows, names, ...rest } = over;
  const placed: [string, string][] = [];
  const d: RestoreDeps = {
    layoutsRestored: async () => {},
    sessions: async () => rows,
    agentKeys: () => names.map((name) => ({ teamKey: TEAM, key: keyOf(name) })),
    resumes: async (handles) => handles.map((h) => resumeOf(h.slice(h.lastIndexOf("/") + 1))),
    relaunch: async (target) => ({ sessionId: `new-${target.row.displayName}` }),
    place: (target, sessionId) => placed.push([target.key, sessionId]),
    now: () => 0,
    ...rest,
  };
  return { d, placed };
}

describe("restoreTargets", () => {
  it("takes each agent tile whose agent ended, once, and leaves a running or unknown one", () => {
    const keys = ["pip", "ada", "pip", "zed", "kim"].map((name) => ({
      teamKey: TEAM,
      key: keyOf(name),
    }));
    keys.push({ teamKey: TEAM, key: "shell-1" });
    const rows = [row("pip", "exited"), row("ada", "running"), row("kim", "exited")];
    expect(restoreTargets(keys, rows).map((t) => t.key)).toEqual([keyOf("pip"), keyOf("kim")]);
  });
});

describe("restoreAgentTabs", () => {
  it("relaunches each ended agent with its resume args and moves it into its tile", async () => {
    const relaunch = vi.fn(
      async (target: { row: SessionListRow }, launch: { resumeArgs: string[] }) => {
        expect(launch.resumeArgs).toEqual(["--resume", `conv-${target.row.displayName}`]);
        return { sessionId: `new-${target.row.displayName}` };
      },
    );
    const { d, placed } = deps({
      rows: [row("pip", "exited"), row("ada", "exited")],
      names: ["pip", "ada"],
      relaunch,
    });
    await restoreAgentTabs(d);
    expect(relaunch).toHaveBeenCalledTimes(2);
    expect(placed).toEqual([
      [keyOf("pip"), "new-pip"],
      [keyOf("ada"), "new-ada"],
    ]);
  });

  it("leaves a tab whose launch kept no conversation, and goes on past one that fails", async () => {
    const relaunch = vi.fn(async (target: { row: SessionListRow }) => {
      if (target.row.displayName === "ada") throw new Error("not installed");
      return { sessionId: `new-${target.row.displayName}` };
    });
    const { d, placed } = deps({
      rows: [row("pip", "exited"), row("ada", "exited"), row("kim", "exited")],
      names: ["pip", "ada", "kim"],
      resumes: async () => [resumeOf("ada"), resumeOf("kim")],
      relaunch,
    });
    await restoreAgentTabs(d);
    expect(relaunch.mock.calls.map(([t]) => t.row.displayName)).toEqual(["ada", "kim"]);
    expect(placed).toEqual([[keyOf("kim"), "new-kim"]]);
  });

  it(`relaunches at most ${RESTORE_CONCURRENCY} at once`, async () => {
    const names = Array.from({ length: 10 }, (_, i) => `a${i}`);
    let running = 0;
    let most = 0;
    const { d, placed } = deps({
      rows: names.map((n) => row(n, "exited")),
      names,
      relaunch: async (target) => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running--;
        return { sessionId: `new-${target.row.displayName}` };
      },
    });
    await restoreAgentTabs(d);
    expect(most).toBe(RESTORE_CONCURRENCY);
    expect(placed).toHaveLength(10);
  });

  it("waits for the tile layouts and the session list, and asks nothing when none ended", async () => {
    let restored!: () => void;
    const resumes = vi.fn(async () => []);
    const { d } = deps({
      rows: [row("pip", "running")],
      names: ["pip"],
      layoutsRestored: () => new Promise<void>((resolve) => (restored = resolve)),
      resumes,
    });
    const done = restoreAgentTabs(d);
    await Promise.resolve();
    restored();
    await done;
    expect(resumes).not.toHaveBeenCalled();
  });
});

describe("a tab a restart can't bring back with its conversation", () => {
  it("says why, and starts fresh in its tile under its own handle", async () => {
    const relaunch = vi.fn(async (target: { row: SessionListRow }, _launch: unknown) => {
      if (target.row.displayName === "ada") throw new Error("not installed");
      return { sessionId: `new-${target.row.displayName}` };
    });
    const { d, placed } = deps({
      rows: [row("pip", "exited"), row("ada", "exited")],
      names: ["pip", "ada"],
      resumes: async () => [
        {
          handle: handleOf("pip"),
          cantResume: "Its CLI can't resume a conversation.",
          cwd: "/repo",
        },
        resumeOf("ada"),
      ],
      relaunch,
    });
    await restoreAgentTabs(d);
    const byHandle = useCantResume.getState().byHandle;
    expect(byHandle[handleOf("pip")]?.reason).toBe("Its CLI can't resume a conversation.");
    expect(byHandle[handleOf("ada")]?.reason).toBe("It couldn't be resumed: not installed");
    expect(placed).toEqual([]);

    await startAgentFresh(handleOf("pip"), d);
    expect(relaunch).toHaveBeenLastCalledWith(expect.objectContaining({ key: keyOf("pip") }), {
      cwd: "/repo",
      resumeArgs: [],
    });
    expect(placed).toEqual([[keyOf("pip"), "new-pip"]]);
    expect(useCantResume.getState().byHandle[handleOf("pip")]).toBeUndefined();
  });

  it("logs how long the restore took, once", async () => {
    let t = 1000;
    const { d } = deps({
      rows: [row("pip", "exited"), row("ada", "exited")],
      names: ["pip", "ada"],
      now: () => (t += 150),
    });
    await restoreAgentTabs(d);
    expect(logs.info).toHaveBeenCalledTimes(1);
    expect(logs.info).toHaveBeenCalledWith("boot", "agent tabs restored: 2 of 2 resumed in 150 ms");
  });
});
