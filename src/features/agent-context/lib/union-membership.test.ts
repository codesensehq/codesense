// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { AgentContextFile, AgentContextView } from "@/tauri/commands";

import { unionMembership } from "./agent-context-model";

const ROOTS: AgentContextView["roots"] = [
  { tier: { kind: "team", org: "alderco", team: "default" }, path: "/c" },
];

function file(logical: string): AgentContextFile {
  return { destination: logical, logical, bytes: 10, root: 0 };
}

/** An agent's team-workspace want set, as `agent_context_preview` resolves it. */
function agent(
  over: Partial<AgentContextView> & { paths?: string[] },
): Parameters<typeof unionMembership>[0][number] {
  const { paths = [], ...rest } = over;
  return {
    roots: ROOTS,
    files: paths.map(file),
    truncated: false,
    entries: [],
    startup: [],
    repo: null,
    repo_overrides: [],
    ...rest,
  };
}

const entry = (path: string) => ({ path, source: "context" as const, files: 1, bytes: 10 });

describe("unionMembership", () => {
  it("is in for a path any agent's set holds, once, whichever tier or agent names it", () => {
    const barb = agent({ paths: ["CLAUDE.md", ".claude/skills/review/SKILL.md"] });
    const bubbles = agent({ paths: ["CLAUDE.md", "runbooks/oncall.md"] });
    const union = unionMembership([barb, bubbles]);
    expect(union("CLAUDE.md")).toEqual({ state: "in" });
    expect(union("runbooks/oncall.md").state).toBe("in");
    expect(union(".claude/skills/review/SKILL.md").state).toBe("in");
  });

  it("is out for a file no agent names (a hydrated-only file)", () => {
    const union = unionMembership([agent({ paths: ["CLAUDE.md"] }), agent({ paths: [] })]);
    expect(union("hydrated/epic-closure.md")).toEqual({ state: "out" });
    expect(union("")).toEqual({ state: "out" });
  });

  it("is out for everything when no agent resolved a path", () => {
    expect(unionMembership([])("CLAUDE.md")).toEqual({ state: "out" });
  });

  it("reads a folder in when one agent holds it whole, and partial when none does", () => {
    const whole = agent({
      paths: [".claude/skills/a/SKILL.md"],
      entries: [entry(".claude/skills")],
    });
    const some = agent({ paths: [".claude/skills/a/SKILL.md", ".claude/skills/b/SKILL.md"] });
    expect(unionMembership([whole])(".claude/skills").state).toBe("in");
    // The second agent holds two files with no entry covering the folder: partial; the
    // first holds it whole, so the union is in.
    expect(unionMembership([some, whole])(".claude/skills").state).toBe("in");
    expect(unionMembership([some])(".claude/skills").state).toBe("partial");
    expect(unionMembership([some])(".claude").state).toBe("partial");
  });

  it("counts a startup path, and the runtime default an agent with no context resolved", () => {
    const startup = agent({ startup: ["CLAUDE.md"], truncated: true });
    expect(unionMembership([startup])("CLAUDE.md").state).toBe("in");
    // `context: null` resolves the runtime default into its entries and files.
    const byDefault = agent({
      paths: [".claude/commands/bmad-help.md", ".claude/hooks/pre.sh"],
      entries: [
        { path: ".claude/commands", source: "default", files: 1, bytes: 10 },
        { path: ".claude/hooks", source: "default", files: 1, bytes: 10 },
      ],
    });
    const union = unionMembership([byDefault]);
    expect(union(".claude/commands/bmad-help.md").state).toBe("in");
    expect(union(".claude/commands").state).toBe("in");
    expect(union(".claude/settings.local.json").state).toBe("out");
  });

  it("counts a context entry past a truncated file list", () => {
    const cut = agent({ truncated: true, entries: [entry("runbooks")] });
    expect(unionMembership([cut])("runbooks/deep/oncall.md").state).toBe("in");
    expect(unionMembership([cut])("docs/guide.md").state).toBe("out");
  });

  it("does not count a path a remove pattern drops", () => {
    const withRemove = agent({
      repo: "github.com/alderco/codesense",
      truncated: true,
      entries: [entry(".claude/skills")],
      repo_overrides: [
        {
          repo: "github.com/alderco/codesense",
          add: [],
          remove: [".claude/skills/draft/**"],
        },
      ],
    });
    const union = unionMembership([withRemove]);
    expect(union(".claude/skills/review/SKILL.md").state).toBe("in");
    expect(union(".claude/skills/draft/SKILL.md").state).toBe("out");
    // Another agent that keeps the file brings it back.
    const keeps = agent({ truncated: true, entries: [entry(".claude/skills")] });
    expect(unionMembership([withRemove, keeps])(".claude/skills/draft/SKILL.md").state).toBe("in");
  });
});
