// SPDX-License-Identifier: MIT
// needs-you parity: every TS surface that counts or lists what needs the person equals the
// one needs-you set, narrowed by its place, on the 14:02 sample day.
//
// The split by runtime: the mock backend derives the `needsYou` topic from the agents and Inbox
// of `tests/fixtures/sample-day-1402.json`, and this harness checks the TS surfaces against the
// fixture's expected set, each card placed by the team whose Inbox holds it. The Rust surfaces
// (`codesense_overview` and the Inbox counts row's `needsYouBySender`) are proven equal to the
// set in cargo (`live_hub/needs_you_tests.rs`). The routines count measures runs, not the set,
// so it is in neither.
//
// To add a surface: append a row to `SURFACES` with its name and a `read(place)` that
// renders or calls the surface over the mock backend and returns the needs-you ids it
// shows for that place. A surface that shows only a count returns ids anyway, from the
// rows it counts, so the parity is on the items and not only their number. A surface on
// the Rust side gets its row in `needs_you_tests.rs` instead.
//
// An agent tile's tab and activity row read the set by session: each running agent's tab wears
// the needs mark when the set holds an item about its session, and its activity row tells a
// question (with its text) or a permission ask. Their rows render each surface for the place's
// running agents over the topic's rows.
//
// The Inbox count (the Inbox pin's badge and the title-bar count) counts Inbox cards only: an
// agent's own item counts on its tab, not here. It shows no ids, so its rows render each surface
// in a window holding the place's teams and compare the number it shows with the set's cards
// there.
import { act, render, screen, waitFor } from "@/test-utils";
import type { SessionListRow } from "@/tauri/commands";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createMockBackend } from "./mock-backend";
import { resolveScenario } from "./scenario";
import { SAMPLE_DAY } from "./sample-day";
import { liveHub, type HubSnapshot } from "@/features/dashboard/lib/live-hub";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { AgentActivityRow } from "@/features/viewer/components/agent-activity-row";
import { AgentTabIcon } from "@/features/viewer/components/agent-tab-face";
import { resetNeedsYouSetForTests } from "@/features/weft/hooks/use-needs-you-set";
import { cardKind } from "./handlers/needs-you";
import mergeCardCases from "../../../tests/fixtures/merge-card-cases.json";
import { readInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import { InboxTitleCount, PinnedEdge } from "@/features/shell/components/pinned-edge";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { sampleDayRows } from "@/features/viewer/lib/story-workspace.test-util";
import {
  needsChipText,
  storyNeeds,
  type NeedsYouRow,
} from "@/features/viewer/lib/workspace-header-model";
import type { Org } from "@/shared/types/domain";
import { OpenWorkStrip } from "@/features/viewer/components/open-work-strip";
import { resetStripSlotsForTests } from "@/features/viewer/stores/strip-slots-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { waitingBySession, waitingLine } from "@/features/viewer/lib/agent-waiting";

/** Each count read the app has had answered. */
const counted = vi.hoisted(() => ({ reads: 0 }));

// The app's count and pin reads go to this file's mock backend in the tiles world, as they do in
// `dev:mock?tiles=on`. The backend loads on the first read: it imports the commands module this
// factory stands in for.
vi.mock("@/tauri/commands", async (original) => {
  let backend: Promise<(cmd: string, args: unknown) => Promise<unknown>> | null = null;
  const call = async (cmd: string, args: unknown) => {
    backend ??= Promise.all([import("./mock-backend"), import("./scenario")]).then(
      ([{ createMockBackend }, { resolveScenario }]) =>
        createMockBackend(resolveScenario(""), "?tiles=on") as unknown as (
          cmd: string,
          args: unknown,
        ) => Promise<unknown>,
    );
    return (await backend)(cmd, args);
  };
  return {
    ...(await original<typeof import("@/tauri/commands")>()),
    agentReadNeedsYouCount: async (team: unknown) => {
      const count = (await call("agent_read_needs_you_count", { team })) as { count: number };
      counted.reads += 1;
      return count;
    },
    windowPinsRead: () => call("window_pins_read", {}),
    windowPinsWrite: (keys: string[]) => call("window_pins_write", { keys }),
  };
});
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));

/** A place a surface is narrowed to: every team, or one team's view. */
type Place = "all" | `team:${string}/${string}`;

const PLACES: Place[] = [
  "all",
  ...SAMPLE_DAY.teams.map((team) => `team:${team.org}/${team.team}` as Place),
];

const invoke = createMockBackend(resolveScenario(""), "");

async function topicIds(place: Place): Promise<string[]> {
  const view = (await invoke("live_hub_subscribe", {
    topic: "needsYou",
    viewKey: place,
  })) as HubSnapshot;
  return view.snapshot.map((row) => row.id).sort();
}

/** Where an expected item sits: a card in the team whose Inbox holds it, an agent's item in
 *  the agent's own team. */
function placeOf(id: string, session: string): { org: string; team: string | null } | undefined {
  const card = SAMPLE_DAY.inbox.find((c) => id === `inbox:${c.org}/${c.team}/${c.messageId}`);
  return card ?? SAMPLE_DAY.agents.find((agent) => agent.session === session);
}

/** The set narrowed by place, from the fixture's expectations. */
function expected(place: Place): string[] {
  return SAMPLE_DAY.expect.needsYou
    .filter((item) => {
      if (place === "all") return true;
      const at = placeOf(item.id, item.session);
      return at?.team != null && place === `team:${at.org}/${at.team}`;
    })
    .map((item) => item.id)
    .sort();
}

/** The agent tiles' Waiting: the topic as an agent tile reads it (every team's set, by session),
 *  shown on the place's items whose session's tile reads as waiting. */
async function tileWaitingIds(place: Place): Promise<string[]> {
  const all = (await invoke("live_hub_subscribe", {
    topic: "needsYou",
    viewKey: "all",
  })) as HubSnapshot;
  const waiting = waitingBySession(all.snapshot);
  const view = (await invoke("live_hub_subscribe", {
    topic: "needsYou",
    viewKey: place,
  })) as HubSnapshot;
  return view.snapshot
    .filter((row) => waiting.has(String(row.session)))
    .map((row) => row.id)
    .sort();
}

const SURFACES: { name: string; read: (place: Place) => Promise<string[]> }[] = [
  { name: "the needsYou topic", read: topicIds },
  { name: "the agent tiles' Waiting", read: tileWaitingIds },
];

/** The teams a window at `place` holds: every team, or the place's own. */
const teamsAt = (place: Place) =>
  SAMPLE_DAY.teams
    .filter((t) => place === "all" || place === `team:${t.org}/${t.team}`)
    .map((t) => ({ org: t.org, team: t.team }));

/** The set's Inbox cards in `place`: what the Inbox count counts. */
const inboxCards = (place: Place) => expected(place).filter((id) => id.startsWith("inbox:"));

/** A window at `place`: the org store holds the place's teams, and the edge holds no pins yet. */
function windowAt(place: Place) {
  const teams = teamsAt(place).map((t) => ({ name: t.team }));
  useOrgStore.setState({
    orgs: [{ slug: "acme", display_name: "Acme", org_root: "/acme", teams } as unknown as Org],
    activeOrgSlug: "acme",
  });
  usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
}

/** Renders `surface` in a window at `place` and returns the number it shows once its count is
 *  read (0 when it shows none). */
async function shown(
  place: Place,
  surface: () => ReturnType<typeof createElement>,
  number: () => string | null | undefined,
): Promise<number> {
  windowAt(place);
  const reads = counted.reads;
  const view = render(surface());
  await waitFor(() => expect(counted.reads - reads).toBe(teamsAt(place).length));
  await act(async () => {});
  const text = number();
  view.unmount();
  return text ? Number(text) : 0;
}

/** Each count surface's number in `place`, read from what it renders. */
const COUNT_SURFACES: { name: string; read: (place: Place) => Promise<number> }[] = [
  {
    name: "the Inbox pin's badge",
    read: (place) =>
      shown(
        place,
        () => createElement(PinnedEdge),
        () => document.querySelector('[data-pin="inbox:acme"] [data-pin-badge]')?.textContent,
      ),
  },
  {
    name: "the title-bar Inbox count",
    read: (place) =>
      shown(
        place,
        () => createElement(InboxTitleCount),
        () =>
          screen
            .queryByRole("button", { name: /^Inbox, \d+ wait on you$/ })
            ?.getAttribute("aria-label")
            ?.match(/\d+/)?.[0],
      ),
  },
];

describe("needs-you parity on the 14:02 sample day", () => {
  it("holds four items in all, four in Delivery and none in Steward or Quick fix", () => {
    expect(PLACES.map((place) => [place, expected(place).length])).toEqual([
      ["all", 4],
      ["team:acme/delivery", 4],
      ["team:acme/steward", 0],
      ["team:acme/quick-fix", 0],
    ]);
  });

  for (const surface of SURFACES)
    for (const place of PLACES)
      it(`${surface.name} equals the set in ${place}`, async () => {
        expect(await surface.read(place)).toEqual(expected(place));
      });

  it("the agent tiles' Waiting lines read the set, the question in its own words", async () => {
    const all = (await invoke("live_hub_subscribe", {
      topic: "needsYou",
      viewKey: "all",
    })) as HubSnapshot;
    const lines = [...waitingBySession(all.snapshot)].map(([session, w]) => [
      session,
      waitingLine(w),
    ]);
    expect(lines.sort()).toEqual([
      ["tab-architect", "Waiting for you · paused at its spend cap"],
      ["tab-design", "Waiting for you · it asks for permission"],
      ["tab-story-418", "Waiting for you · a PR to merge or send back"],
      ["tab-story-431", "Waiting for you · pins per window or per group?"],
    ]);
  });

  for (const surface of COUNT_SURFACES)
    for (const place of PLACES)
      it(`${surface.name} counts the set's Inbox cards in ${place}`, async () => {
        expect(await surface.read(place)).toBe(inboxCards(place).length);
      });

  it("the Inbox count reads 2 in Delivery: the merge card and the question, no FYI", async () => {
    expect(inboxCards("team:acme/delivery")).toEqual([
      "inbox:acme/delivery/9101",
      "inbox:acme/delivery/9102",
    ]);
    expect(await readInboxWaiting(teamsAt("team:acme/delivery"))).toBe(2);
    // Steward's update is unread mail to the person, and is not counted.
    expect(await readInboxWaiting(teamsAt("team:acme/steward"))).toBe(0);
  });

  it("the title-bar count is named Inbox, 2 wait on you", async () => {
    const teams = SAMPLE_DAY.teams.filter((t) => t.org === "acme").map((t) => ({ name: t.team }));
    useOrgStore.setState({
      orgs: [{ slug: "acme", display_name: "Acme", org_root: "/acme", teams } as unknown as Org],
      activeOrgSlug: "acme",
    });
    render(createElement(InboxTitleCount));
    expect(await screen.findByRole("button", { name: "Inbox, 2 wait on you" })).toBeTruthy();
  });

  it("places each topic row by its session's team and work item", async () => {
    const view = (await invoke("live_hub_subscribe", {
      topic: "needsYou",
      viewKey: "all",
    })) as HubSnapshot;
    const question = view.snapshot.find((row) => row.id === "inbox:acme/delivery/9102");
    expect(question).toMatchObject({
      kind: "question",
      org: "acme",
      team: "delivery",
      workItem: "wi_00000000000000a1",
      question: "pins per window or per group?",
      messageId: 9102,
    });
  });

  it("the story workspace header's chip shows the set's items about each story, and only then", async () => {
    const place: Place = "team:acme/delivery";
    const view = (await invoke("live_hub_subscribe", {
      topic: "needsYou",
      viewKey: place,
    })) as HubSnapshot;
    const items = view.snapshot as unknown as NeedsYouRow[];
    const sessions = sampleDayRows();
    const stories = [...new Set(sessions.flatMap((row) => (row.story ? [row.story] : [])))];
    const shown = stories.flatMap((story) => {
      const narrowed = storyNeeds(items, sessions, story);
      expect(needsChipText(narrowed) !== null, story).toBe(narrowed.length > 0);
      return narrowed.map((item) => item.id);
    });
    expect(shown.length).toBeGreaterThan(0);
    // Every item a chip shows is one of the set's, and none shows on two stories' chips.
    for (const id of shown) expect(expected(place)).toContain(id);
    expect(new Set(shown).size).toBe(shown.length);
  });

  it("the open-work strip's needs marks are the set's items about each chip's story", async () => {
    const place: Place = "team:acme/delivery";
    resetNeedsYouSetForTests();
    resetStripSlotsForTests();
    vi.spyOn(liveHub, "watch").mockImplementation((topic, viewKey, callback) => {
      if (topic === "needsYou")
        void (invoke("live_hub_subscribe", { topic, viewKey }) as Promise<HubSnapshot>).then(
          (snapshot) => callback(snapshot),
        );
      return () => {};
    });
    const sessions = sampleDayRows();
    useInboxSessionsStore.setState({ sessions });
    // The fixture's strip: its numbered stories, and its groups by name.
    const teamKey = "acme:delivery";
    const stories = SAMPLE_DAY.strip.filter((chip) => chip.kind === "workspace");
    const groups = SAMPLE_DAY.strip.filter((chip) => chip.kind === "group" && chip.name !== "CLI");
    useViewerStore.setState({
      workspaces: {
        [teamKey]: stories.map(
          (chip): Workspace => ({
            id: `story:${chip.name}`,
            kind: "story",
            cwd: `/wt/${chip.name}`,
            status: "ready",
            storyId: chip.name,
          }),
        ),
      },
      namedGroupsByTeam: {
        [teamKey]: groups.map((chip, i) => ({ id: `g${i}`, name: chip.name, workspaceIds: [] })),
      },
      terminalLayout: { ...useViewerStore.getState().terminalLayout, tiles: true },
    });
    const view = (await invoke("live_hub_subscribe", {
      topic: "needsYou",
      viewKey: place,
    })) as HubSnapshot;
    const items = view.snapshot as unknown as NeedsYouRow[];
    render(createElement(OpenWorkStrip, { teamKey }));
    const marked = () =>
      [...document.querySelectorAll("[data-strip-chip]")]
        .filter((el) => el.getAttribute("aria-label")?.endsWith(", needs you"))
        .map((el) => el.getAttribute("data-strip-chip"));
    const expectedMarked = stories
      .filter((chip) => storyNeeds(items, sessions, chip.name).length > 0)
      .map((chip) => `story:${chip.name}`);
    // Both of the fixture's numbered stories carry the mark, as their headers' chips do.
    expect(expectedMarked).toHaveLength(2);
    await waitFor(() => expect(marked()).toEqual(expectedMarked));
    // A group chip is named by its group, then its ⌃⌘ key where it has one.
    for (const chip of groups)
      expect(
        screen.getByRole("button", {
          name: (name) => name === chip.name || name.startsWith(`${chip.name}, `),
        }),
      ).toBeTruthy();
  });

  it("tells a merge card from a question by the shared case table", () => {
    for (const { name, summary, text, kind } of mergeCardCases.cases)
      expect(cardKind({ summary, text }), name).toBe(kind);
  });

  for (const place of PLACES)
    it(`the agent tabs' needs marks are the set's sessions in ${place}`, async () => {
      const marked = await agentTiles(place, (key) =>
        createElement(AgentTabIcon, { tileKey: key }),
      );
      const sessions = [...new Set(expected(place).map(sessionOf))].sort();
      await waitFor(() =>
        expect(
          marked()
            .filter(([, el]) => el.querySelector("[data-tile-tab-needs]"))
            .map(([sid]) => sid)
            .sort(),
        ).toEqual(sessions),
      );
    });

  it("the activity row tells the set's question, with its text, and its permission ask", async () => {
    const rows = await agentTiles("team:acme/delivery", (key, session) =>
      createElement(AgentActivityRow, { tileKey: key, sessionId: session, live: false }),
    );
    const stateOf = (sid: string) =>
      rows()
        .find(([s]) => s === sid)?.[1]
        .querySelector<HTMLElement>("[data-state]")?.dataset.state;
    await waitFor(() => expect(stateOf("tab-story-431")).toBe("waiting"));
    const question = rows().find(([s]) => s === "tab-story-431")![1];
    expect(question.textContent).toContain("Waiting for you · pins per window or per group?");
    expect(stateOf("tab-design")).toBe("input-needed");
    // Every other running agent's row tells its work, not a wait.
    expect(
      rows()
        .filter(([sid]) => sid !== "tab-story-431" && sid !== "tab-design")
        .map(([sid]) => stateOf(sid))
        .every((state) => state === "working"),
    ).toBe(true);
  });
});

/** The session an item of the set is about, from the fixture. */
const sessionOf = (id: string) =>
  SAMPLE_DAY.expect.needsYou.find((item) => item.id === id)!.session;

/** Renders `surface` for each running agent of a team in `place`, as an agent tile names it, with
 *  the host's needs-you set from the topic's rows; returns a reader of each one's element by
 *  session. */
async function agentTiles(
  place: Place,
  surface: (tileKey: string, session: string) => ReturnType<typeof createElement>,
): Promise<() => [string, HTMLElement][]> {
  resetNeedsYouSetForTests();
  vi.spyOn(liveHub, "watch").mockImplementation((topic, viewKey, callback) => {
    if (topic === "needsYou")
      void (invoke("live_hub_subscribe", { topic, viewKey }) as Promise<HubSnapshot>).then(
        (snapshot) => callback(snapshot),
      );
    return () => {};
  });
  const agents = SAMPLE_DAY.agents.filter(
    (a) =>
      a.team && a.state !== "ended" && (place === "all" || place === `team:${a.org}/${a.team}`),
  );
  useInboxSessionsStore.setState({
    sessions: agents.map(
      (a) =>
        ({
          handle: `_worker/${a.org}/${a.team}/${a.handle}`,
          sessionId: a.session,
          state: "running",
        }) as SessionListRow,
    ),
  });
  const view = render(
    createElement(
      "div",
      null,
      agents.map((a) =>
        createElement(
          "span",
          { key: a.session, "data-probe": a.session },
          surface(`agent:${a.org}:${a.team}/${a.handle}`, a.session),
        ),
      ),
    ),
  );
  await act(async () => {});
  return () =>
    [...view.container.querySelectorAll<HTMLElement>("[data-probe]")].map((el) => [
      el.dataset.probe!,
      el,
    ]);
}
