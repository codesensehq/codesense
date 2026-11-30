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
// The Inbox count (the Inbox pin's badge and the title-bar count) counts Inbox cards only: an
// agent's own item counts on its tab, not here. It returns no ids, so its rows compare its number
// with the set's cards in the place, a window there holding the place's teams.
import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createMockBackend } from "./mock-backend";
import { resolveScenario } from "./scenario";
import { SAMPLE_DAY } from "./sample-day";
import type { HubSnapshot } from "@/features/dashboard/lib/live-hub";
import { cardKind } from "./handlers/needs-you";
import mergeCardCases from "../../../tests/fixtures/merge-card-cases.json";
import { readInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import { InboxTitleCount } from "@/features/shell/components/pinned-edge";
import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

// The app's count read goes to this file's mock backend, as it does in `dev:mock`. The backend
// loads on the first read: it imports the commands module this factory stands in for.
vi.mock("@/tauri/commands", async (original) => {
  let backend: ((cmd: string, args: unknown) => Promise<unknown>) | null = null;
  return {
    ...(await original<typeof import("@/tauri/commands")>()),
    agentReadNeedsYouCount: async (team: unknown) => {
      if (!backend) {
        const { createMockBackend } = await import("./mock-backend");
        const { resolveScenario } = await import("./scenario");
        backend = createMockBackend(resolveScenario(""), "") as unknown as NonNullable<
          typeof backend
        >;
      }
      return backend!("agent_read_needs_you_count", { team }) as Promise<{ count: number }>;
    },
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

const SURFACES: { name: string; read: (place: Place) => Promise<string[]> }[] = [
  { name: "the needsYou topic", read: topicIds },
];

/** The teams a window at `place` holds: every team, or the place's own. */
const teamsAt = (place: Place) =>
  SAMPLE_DAY.teams
    .filter((t) => place === "all" || place === `team:${t.org}/${t.team}`)
    .map((t) => ({ org: t.org, team: t.team }));

/** The set's Inbox cards in `place`: what the Inbox count counts. */
const inboxCards = (place: Place) => expected(place).filter((id) => id.startsWith("inbox:"));

/** Each count surface's number in `place`. */
const COUNT_SURFACES: { name: string; read: (place: Place) => Promise<number> }[] = [
  { name: "the Inbox pin's badge", read: (place) => readInboxWaiting(teamsAt(place)) },
  { name: "the title-bar Inbox count", read: (place) => readInboxWaiting(teamsAt(place)) },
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

  it("tells a merge card from a question by the shared case table", () => {
    for (const { name, summary, text, kind } of mergeCardCases.cases)
      expect(cardKind({ summary, text }), name).toBe(kind);
  });
});
