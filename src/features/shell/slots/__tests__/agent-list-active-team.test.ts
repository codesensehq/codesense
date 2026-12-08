// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { Window as DocWindow } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";

const KIT = ["kit.js", "virtual-list.js"]
  .map((file) => readFileSync(`src-tauri/src/http/routes/dashboard_kit/${file}`, "utf8"))
  .join("\n");
const PANE = readFileSync("src/features/shell/slots/__fixtures__/agent-list-pane.html", "utf8");

type Team = { org: string; team: string };

/** Two open teams, each with its own live sessions; dev has a workspace group (rail). */
function world() {
  const teams: [Team, string[]][] = [
    [{ org: "acme", team: "dev" }, ["d0", "d1", "d2"]],
    [{ org: "acme", team: "ops" }, ["o0", "o1"]],
  ];
  const sessions = teams.flatMap(([team, ids]) =>
    ids.map((id) => ({
      id,
      sessionId: id,
      handle: id,
      alive: true,
      state: "running",
      effectiveStatus: "running",
      team,
      rowNames: { primary: `Agent ${id}`, secondary: "", full: `Agent ${id}` },
    })),
  );
  const refs = teams.flatMap(([{ org, team }, ids]) =>
    ids.map((id, order) => ({
      id: `r-${id}`,
      sessionRef: id,
      teamKey: `${org}:${team}`,
      order,
      workspaceRef: `ws-${team}`,
      workspace: { id: `ws-${team}`, label: `Work ${team}`, kind: "story" },
    })),
  );
  const state = {
    id: "agentList:state",
    rowType: "state",
    ready: true,
    teamOrder: ["acme:dev", "acme:ops"],
    teamNames: {
      "acme:dev": { org: "acme", team: "dev" },
      "acme:ops": { org: "acme", team: "ops" },
    },
    pane: {
      openTeams: ["acme:dev", "acme:ops"],
      rails: { "acme:dev": [{ railKey: "r", title: "Current", kind: "custom" }] },
      railKeys: { "acme:dev": { "ws-dev": "r" } },
    },
  };
  return {
    sessions,
    agentList: [...refs, state],
    "ui:dock": [{ id: "ui:dock", folds: {}, selected: null, pins: {} }],
    inbox: [],
  } as Record<string, unknown[]>;
}

let win: DocWindow | null = null;
afterEach(async () => {
  await win?.happyDOM.close();
  win = null;
});

/** Boot the shipped pane with a stub host whose active context is `active`. */
function boot(active: Team | null) {
  const data = world();
  const host = { active, slot: [] as ((context: unknown) => void)[] };
  win = new DocWindow({
    url: "http://f-test.localhost:9322/",
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableCSSFileLoading: true,
      disableJavaScriptFileLoading: true,
      handleDisabledFileLoadingAsSuccess: true,
    } as never,
  });
  const listeners: Record<string, (snapshot: unknown, delta: unknown) => void> = {};
  (win as unknown as { codesense: unknown }).codesense = {
    has: () => true,
    subscribe: (topic: string, options: { onChange: (s: unknown, d: unknown) => void }) => {
      listeners[topic] = options.onChange;
      const snapshot = { snapshot: data[topic] ?? [] };
      if (topic !== "agentList") setTimeout(() => options.onChange(snapshot, null));
      return Promise.resolve(snapshot);
    },
    unsubscribe: () => {},
    context: async () => ({ org: "acme", team: "dev", activeTeam: host.active }),
    onSlotContext: (cb: (context: unknown) => void) => {
      host.slot.push(cb);
      return () => {};
    },
    onVisibility: (cb: (shown: boolean) => void) => cb(true),
    onIntent: () => () => {},
    onTeardown: () => () => {},
    onFlush: () => () => {},
    onFocusIn: () => () => {},
    onFocusReturn: () => () => {},
    ready: () => {},
    act: async () => ({}),
    invoke: async () => ({}),
  };
  win.document.write(`<script>${KIT}</script>${PANE}`);
  const doc = win.document as unknown as Document;
  return {
    doc,
    count: () => doc.getElementById("count")!.textContent,
    listed: () =>
      [...doc.querySelectorAll<HTMLElement>("[data-row-id]")]
        .map((row) => row.dataset.rowId!)
        .filter((id) => id.startsWith("r-"))
        .sort(),
    /** Switch the app's active context; the dock's slot context follows it. */
    switchTo: (team: Team) => {
      host.active = team;
      for (const cb of host.slot) cb({ slotId: "dock", team, width: 268, narrow: false });
    },
  };
}

const settle = async (check: () => void) => {
  for (let tries = 0; ; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    try {
      check();
      return;
    } catch (error) {
      if (tries > 100) throw error;
    }
  }
};

// Architecture: the hub sends every open team's sessions; the pane keeps the active context's.
describe("the built-in agent list counts and lists only the active context's sessions", () => {
  it("counts and lists only the active team's rows", async () => {
    const pane = boot({ org: "acme", team: "dev" });
    await settle(() => {
      expect(pane.count()).toBe("3");
      expect(pane.listed()).toEqual(["r-d0", "r-d1", "r-d2"]);
    });
  });

  it("re-scopes the rows and the count when the active team switches", async () => {
    const pane = boot({ org: "acme", team: "dev" });
    await settle(() => expect(pane.count()).toBe("3"));
    pane.switchTo({ org: "acme", team: "ops" });
    await settle(() => {
      expect(pane.count()).toBe("2");
      expect(pane.listed()).toEqual(["r-o0", "r-o1"]);
    });
  });

  it("shows no workspace group scope, even when a team has workspace groups", async () => {
    const pane = boot({ org: "acme", team: "dev" });
    await settle(() => expect(pane.count()).toBe("3"));
    expect(pane.doc.getElementById("al-scope")).toBeNull();
    expect(pane.doc.querySelector("[aria-label='Workspace group scope']")).toBeNull();
    expect(pane.doc.body.textContent).not.toMatch(/All workspace groups|custom group/);
  });
});
