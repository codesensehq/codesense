// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  agentIdOfKey,
  applyPersona,
  personaRoles,
  defaultAgentKey,
  launchHandle,
  launchMachineLock,
  suggestName,
  toLaunchArgs,
  validateLaunch,
  type LaunchSheetForm,
} from "./launch-sheet";
import type { AgentRow, RoleConfig } from "@/tauri/commands";

const form = (patch: Partial<LaunchSheetForm> = {}): LaunchSheetForm => ({
  agentKey: "acme/backend/triage",
  manager: null,
  where: "story",
  storyId: "BUG-151",
  name: "Replay checker",
  queueRole: undefined,
  face: null,
  task: "",
  ...patch,
});

describe("launch sheet rules", () => {
  it("needs an agent, a story for a story launch, a usable name", () => {
    expect(validateLaunch(form())).toEqual({});
    expect(Object.keys(validateLaunch(form({ agentKey: "" })))).toEqual(["agentKey"]);
    expect(Object.keys(validateLaunch(form({ storyId: "  " })))).toEqual(["storyId"]);
    // A team folder needs no story.
    expect(validateLaunch(form({ where: "team-workspace", storyId: "" }))).toEqual({});
    expect(validateLaunch(form({ name: "" })).name).toMatch(/name/);
    expect(validateLaunch(form({ name: "!!!" })).name).toMatch(/letter or digit/);
    expect(validateLaunch(form({ name: "x".repeat(65) })).name).toMatch(/64/);
  });

  it("turns the form into the launch command's args, leaving blanks out", () => {
    expect(
      toLaunchArgs(
        form({
          manager: "BUG-151#triage",
          queueRole: "qa",
          face: "builtin-funny:robot",
          task: "Check the replay.",
          name: "  Replay checker ",
        }),
      ),
    ).toEqual({
      target: "story",
      storyId: "BUG-151",
      name: "Replay checker",
      agent: "acme/backend/triage",
      initialPrompt: "Check the replay.",
      launchedBy: "BUG-151#triage",
      queueRole: "qa",
      avatar: "builtin-funny:robot",
      persona: null,
    });
    expect(toLaunchArgs(form({ where: "team-workspace", task: "   " }))).toEqual({
      target: "team-workspace",
      name: "Replay checker",
      agent: "acme/backend/triage",
      persona: null,
    });
    expect(toLaunchArgs(form({ queueRole: null }))).toHaveProperty("queueRole", null);
    expect(toLaunchArgs(form())).not.toHaveProperty("queueRole");
    expect(toLaunchArgs(form({ queueRole: "reviewer" }))).toHaveProperty("queueRole", "reviewer");
  });

  it("names a launch after its agent, numbering past the names already running", () => {
    expect(suggestName("Triage", [])).toBe("Triage");
    expect(suggestName("Triage", ["triage", "Triage 2"])).toBe("Triage 3");
    expect(suggestName("", [])).toBe("Agent");
  });

  it("predicts the handle the backend gives a launch", () => {
    expect(launchHandle(form({ name: "Replay  Checker!" }))).toBe("BUG-151#replay-checker");
    expect(launchHandle(form({ where: "team-workspace", name: "Sprint 1" }))).toBe("sprint-1");
  });

  it("reads an agent's id from its key and defaults to the built-in Claude", () => {
    expect(agentIdOfKey("acme/backend/triage")).toBe("triage");
    expect(agentIdOfKey("builtin/claude")).toBe("claude");
    const row = (key: string, archived = false) => ({ key, archived }) as AgentRow;
    expect(defaultAgentKey([row("acme/backend/triage"), row("builtin/claude")])).toBe(
      "builtin/claude",
    );
    expect(defaultAgentKey([row("x/y/z", true), row("acme/backend/triage")])).toBe(
      "acme/backend/triage",
    );
    expect(defaultAgentKey([])).toBe("");
  });
});

describe("launch sheet existing field contract", () => {
  it.each(["story", "team-workspace"] as const)(
    "preserves every non-destination field for %s",
    (where) => {
      const value = form({
        where,
        storyId: " BUG-151 ",
        agentKey: "acme/backend/triage",
        manager: "BUG-151#manager",
        name: "  Replay checker  ",
        role: "investigator",
        queueRole: "qa",
        face: "builtin-funny:robot",
        task: "  /resume\nKeep this spacing.  ",
      });
      expect(validateLaunch(value)).toEqual({});
      expect(toLaunchArgs(value, "box")).toEqual({
        target: where,
        ...(where === "story" ? { storyId: "BUG-151", machineId: "box" } : {}),
        name: "Replay checker",
        agent: "acme/backend/triage",
        initialPrompt: "  /resume\nKeep this spacing.  ",
        launchedBy: "BUG-151#manager",
        role: "investigator",
        queueRole: "qa",
        avatar: "builtin-funny:robot",
        persona: null,
      });
      expect(validateLaunch({ ...value, name: "" }).name).toBe(
        "Give it a name: it becomes the tab's name.",
      );
      expect(validateLaunch({ ...value, name: "!!!" }).name).toBe(
        "Use at least one letter or digit.",
      );
      expect(validateLaunch({ ...value, name: "a".repeat(65) }).name).toBe(
        "Keep it to 64 characters.",
      );
      expect(validateLaunch({ ...value, agentKey: "" }).agentKey).toBe("Pick the agent to launch.");
    },
  );
  it("freezes the serialized story launch arguments, including property order and prompt whitespace", () => {
    expect(
      JSON.stringify(
        toLaunchArgs(
          form({
            storyId: " BUG-151 ",
            manager: "BUG-151#manager",
            face: "builtin-funny:robot",
            task: "  /resume\nContinue.  ",
          }),
          "box",
        ),
      ),
    ).toBe(
      '{"target":"story","storyId":"BUG-151","machineId":"box","name":"Replay checker","agent":"acme/backend/triage","initialPrompt":"  /resume\\nContinue.  ","launchedBy":"BUG-151#manager","avatar":"builtin-funny:robot","persona":null}',
    );
  });
});

describe("launchMachineLock", () => {
  it("says a team folder runs here, or with tiles on a shared folder", () => {
    const labelOf = (id: string) => id;
    expect(launchMachineLock("team-workspace", "", null, labelOf)?.reason).toMatch(
      /^A team folder runs on /,
    );
    expect(launchMachineLock("team-workspace", "", null, labelOf, true)?.reason).toMatch(
      /^A shared folder runs on /,
    );
  });
});

describe("launch persona", () => {
  const role = (id: string, persona?: RoleConfig["persona"]): RoleConfig => ({
    id,
    name: id,
    icon: null,
    defaultHandler: null,
    ...(persona ? { persona } : {}),
  });
  const roles = [
    role("coordinator", { name: "Ada", avatar: "#ff8800" }),
    role("plain"),
    role("blank", { name: "  " }),
  ];

  it("lists only the roles that have a persona", () => {
    expect(personaRoles(roles).map((r) => r.id)).toEqual(["coordinator"]);
  });

  it("launches as today with Name, Face and Persona untouched", () => {
    const untouched = applyPersona(
      form({ name: "" }),
      null,
      { name: false, face: false },
      "Triage",
    );
    expect(untouched).toMatchObject({ name: "Triage", face: null, persona: null });
    expect(validateLaunch(untouched)).toEqual({});
    const args = toLaunchArgs(untouched);
    expect(args.persona).toBeNull();
    expect(args.name).toBe("Triage");
    expect(args).not.toHaveProperty("avatar");
    expect(args).not.toHaveProperty("nameSetByPerson");
  });

  it("fills Name and Face from a chosen persona unless the person changed them", () => {
    const worn = applyPersona(form(), roles[0], { name: false, face: false }, "Triage");
    expect(worn).toMatchObject({ name: "Ada", face: "#ff8800", persona: "coordinator" });
    expect(toLaunchArgs(worn)).toMatchObject({
      name: "Ada",
      avatar: "#ff8800",
      persona: "coordinator",
    });
    const kept = applyPersona(
      form({ name: "Wendy", face: "builtin-funny:robot" }),
      roles[0],
      { name: true, face: true },
      "Triage",
    );
    expect(kept).toMatchObject({
      name: "Wendy",
      face: "builtin-funny:robot",
      persona: "coordinator",
    });
    // A role without a persona is None.
    expect(
      applyPersona(form(), roles[1], { name: false, face: false }, "Triage").persona,
    ).toBeNull();
  });

  it("marks a name the person typed so a role claim keeps it", () => {
    expect(toLaunchArgs(form({ nameSetByPerson: true }))).toHaveProperty("nameSetByPerson", true);
    expect(toLaunchArgs(form({ nameSetByPerson: false }))).not.toHaveProperty("nameSetByPerson");
  });
});
