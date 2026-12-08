// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { inProcessVerb, isGrantDenial, mcpCallError, toolFailure, toolResult } from "./mcp-call";
import { VERB_REGISTRY } from "./verb-registry.generated";

describe("the in-process target of a codesense tool", () => {
  it("is the read verb its tool twins", () => {
    expect(inProcessVerb("list_sessions")).toBe("sessions");
    expect(inProcessVerb("query_context")).toBe("queryContext");
  });

  it("refuses a write twin, a tool with no page verb and the mcp verbs' own twins", () => {
    for (const tool of [
      "send_to_session",
      "delete_content_file",
      "no_such_tool",
      "codesense_call_tool",
      "codesense_search_tools",
    ])
      expect(inProcessVerb(tool), tool).toBeNull();
  });

  it("refuses commands.run, which is read-class but runs a command", () => {
    const run = VERB_REGISTRY.find((verb) => verb.name === "commands.run");
    expect(run?.class).toBe("read");
    expect(inProcessVerb("command_run")).toBeNull();
  });

  it("picks the first verb by name when a tool twins two", () => {
    expect(inProcessVerb("describe_setup")).toBe("setup");
  });

  it("only ever names a read-class verb of the registry", () => {
    for (const verb of VERB_REGISTRY) {
      if (!verb.mcpTwin) continue;
      const target = inProcessVerb(verb.mcpTwin);
      if (target === null) continue;
      expect(VERB_REGISTRY.find((v) => v.name === target)?.class, target).toBe("read");
    }
  });
});

describe("results", () => {
  it("passes an object through as text and structured content", () => {
    expect(toolResult({ rows: [] })).toEqual({
      content: [{ type: "text", text: '{"rows":[]}' }],
      structuredContent: { rows: [] },
      isError: false,
    });
  });

  it("keeps an array, a string or a missing value as text only", () => {
    expect(toolResult([1])).toEqual({ content: [{ type: "text", text: "[1]" }], isError: false });
    expect(toolResult("hi")).toEqual({ content: [{ type: "text", text: "hi" }], isError: false });
    expect(toolResult(undefined).content[0].text).toBe("null");
  });

  it("reports a failed verb as an error result, not a typed error", () => {
    expect(toolFailure(new Error("boom"))).toEqual({
      content: [{ type: "text", text: "boom" }],
      isError: true,
    });
  });

  it("shapes a typed error like the host's, naming the server only when given", () => {
    expect(mcpCallError("timeout", "slow")).toEqual({
      status: "error",
      error: "timeout",
      message: "slow",
    });
    expect(mcpCallError("needs-login", "sign in", "gmail").server).toBe("gmail");
    expect(isGrantDenial("denied: grant")).toBe(true);
    expect(isGrantDenial("denied: write budget")).toBe(false);
  });
});
