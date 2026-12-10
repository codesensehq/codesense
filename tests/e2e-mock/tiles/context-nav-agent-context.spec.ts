// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { navOnContext, skipForemanLanding } from "./fixtures/app-layout";

test.beforeEach(async ({ page }) => {
  await skipForemanLanding(page);
  await navOnContext(page);
});

/**
 * The Context nav's Files view hides the files an agent gets at launch, and its "Agent context"
 * filter shows only them. The team's two agents (the `?context=demo` world): Barb holds the
 * runtime default (CLAUDE.md, .claude/commands, .claude/skills, …) and Bubbles names CLAUDE.md
 * and .claude/skills, so a file in both is one row. `hydrated/epic-closure.md` is in neither set.
 */

const TEAM = "acme/widgets:default";
const BARB = "acme/widgets/default/barb";
const FILES = [
  "CLAUDE.md",
  ".claude/commands/bmad-help.md",
  ".claude/skills/review/SKILL.md",
  ".claude/skills/review/checklist.md",
  ".claude/skills/triage-slack/SKILL.md",
  ".claude/settings.local.json",
  "docs/guide.md",
  "docs/architecture/adr-001-agents.md",
  "_bmad-output/04-sync-engine/SPEC.md",
  "hydrated/epic-closure.md",
];

/** The team's scanned content is `FILES`, and (with `failPreview`) every agent's preview fails. */
async function seed(page: Page, failPreview = false) {
  await page.addInitScript(
    ([files, fail]) => {
      type Internals = {
        invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
      };
      type Node = {
        dirPath: string;
        dirName: string;
        absoluteDirPath: string;
        stories: never[];
        docs: { fileName: string; filePath: string }[];
        subEpics: Node[];
        orderError: null;
        mainDoc: null;
      };
      const tree = (root: string): Node => {
        const make = (dirPath: string): Node => ({
          dirPath,
          dirName: dirPath.split("/").pop() ?? "",
          absoluteDirPath: dirPath ? `${root}/${dirPath}` : root,
          stories: [],
          docs: [],
          subEpics: [],
          orderError: null,
          mainDoc: null,
        });
        const top = make("");
        const dirs = new Map<string, Node>([["", top]]);
        const dirOf = (dirPath: string): Node => {
          const known = dirs.get(dirPath);
          if (known) return known;
          const node = make(dirPath);
          dirs.set(dirPath, node);
          dirOf(
            dirPath.includes("/") ? dirPath.slice(0, dirPath.lastIndexOf("/")) : "",
          ).subEpics.push(node);
          return node;
        };
        for (const rel of files) {
          const at = rel.lastIndexOf("/");
          const parent = dirOf(at < 0 ? "" : rel.slice(0, at));
          parent.docs.push({ fileName: rel.slice(at + 1), filePath: `${root}/${rel}` });
        }
        return top;
      };
      let installed: Internals;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => installed,
        set: (internals: Internals) => {
          installed = internals;
          const original = internals.invoke.bind(internals);
          internals.invoke = (command, args = {}) => {
            const root = String(args.teamContentPath ?? "");
            if (command === "scan_pipeline_tree" && root.includes("/acme/widgets/default/content"))
              return Promise.resolve(tree(root));
            if (command === "agent_context_preview" && fail)
              return Promise.reject(new Error("preview failed"));
            return original(command, args);
          };
        },
      });
    },
    [FILES, failPreview] as const,
  );
}

async function openTeam(page: Page) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?tiles=on&context=demo");
  await page.waitForFunction(() =>
    window.__stores?.useOrgStore.getState().orgs.some((o) => o.slug === "acme/widgets"),
  );
  await expect(page.getByRole("navigation", { name: "Team" })).toBeVisible({ timeout: 30_000 });
  // The dev server may reload the page once while it warms up: switch again if it did.
  await expect(async () => {
    await page.evaluate(() => {
      const { useOrgStore: org, useViewerStore: viewer } = window.__stores!;
      org.getState().setActiveOrg("acme/widgets");
      org.getState().setActiveTeam("default");
      viewer.setState({ workspaceTraySeenCoachmark: true });
    });
  }).toPass({ timeout: 30_000 });
  await expect(nav(page).getByTestId("left-nav-filter-field")).toBeVisible({ timeout: 30_000 });
}

/** The team nav: another surface draws the same list, so every lookup stays inside it. */
const nav = (page: Page) => page.getByRole("navigation", { name: "Team" });
const row = (page: Page, rel: string) => nav(page).locator(`[data-filepath$="/content/${rel}"]`);
const folderRow = (page: Page, name: string) =>
  nav(page).locator("button[aria-expanded]").filter({ hasText: name }).first();

async function expand(page: Page, name: string) {
  const button = folderRow(page, name);
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
}

async function toggleFilter(page: Page) {
  await nav(page).getByTestId("left-nav-lens-button").click();
  // The menu is portalled out of the nav.
  await page.getByTestId("left-nav-agent-context").click();
  await page.keyboard.press("Escape");
}

/** An agent edit made as the editor or the right-click menu would. */
const editAgent = (page: Page, op: "add" | "remove", path: string) =>
  page.evaluate(
    ([key, op, path]) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args: Record<string, unknown>) => Promise<unknown>;
          };
        }
      ).__TAURI_INTERNALS__;
      return internals.invoke("agent_context_preview", { key }).then((view: { revision: number }) =>
        internals.invoke("agent_context_update", {
          key,
          baseRevision: view.revision,
          op,
          path,
          dest: null,
          entries: null,
          repo: null,
        }),
      );
    },
    [BARB, op, path] as const,
  );

const tiles = (page: Page) =>
  page.evaluate(
    (teamKey) => JSON.stringify(window.__stores!.useViewerStore.getState().openTabs[teamKey] ?? []),
    TEAM,
  );

test("the default Files view hides agent context and keeps the rest, folders by what is left in them @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seed(page);
  await openTeam(page);

  // AC 1: CLAUDE.md is in both agents' sets, so it is gone; the folders that hold only agent
  // context go with their files, and a folder with a file outside the set stays, listing it.
  await expect(folderRow(page, "docs")).toBeVisible();
  await expect(row(page, "CLAUDE.md")).toHaveCount(0);
  await expect(folderRow(page, "_bmad-output")).toBeVisible();
  await expect(folderRow(page, "hydrated")).toBeVisible();
  await expect(folderRow(page, ".claude")).toBeVisible();
  await expand(page, ".claude");
  await expect(row(page, ".claude/settings.local.json")).toBeVisible();
  await expect(folderRow(page, "skills")).toHaveCount(0);
  await expect(folderRow(page, "commands")).toHaveCount(0);
  // AC 3: a file in neither set (a hydrated-only file) lists.
  await expand(page, "hydrated");
  await expect(row(page, "hydrated/epic-closure.md")).toBeVisible();
  await expect(nav(page).getByTestId("left-nav-agent-context-note")).toHaveCount(0);
});

test("the Agent context filter shows only agent context, a file in two agents' sets once @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seed(page);
  await openTeam(page);
  await expect(row(page, "CLAUDE.md")).toHaveCount(0);

  await toggleFilter(page);
  // AC 2: the chip reads "Agent context"; the files are listed with their folders above them.
  await expect(nav(page).getByTestId("left-nav-agent-context-chip")).toHaveText(/Agent context/);
  await expect(row(page, "CLAUDE.md")).toHaveCount(1);
  await expect(row(page, ".claude/commands/bmad-help.md")).toHaveCount(1);
  await expect(row(page, ".claude/skills/review/SKILL.md")).toHaveCount(1);
  await expect(row(page, ".claude/skills/triage-slack/SKILL.md")).toHaveCount(1);
  // Barb's default and Bubbles' context both hold CLAUDE.md and the skills: one row each.
  await expect(nav(page).locator('[data-filepath$="/CLAUDE.md"]')).toHaveCount(1);
  // AC 3: the hydrated-only file and the config outside both sets are not here.
  await expect(row(page, "hydrated/epic-closure.md")).toHaveCount(0);
  await expect(row(page, ".claude/settings.local.json")).toHaveCount(0);
  await expect(row(page, "docs/guide.md")).toHaveCount(0);
  // The filter is kept per team, like the story lens.
  expect(
    await page.evaluate(
      (teamKey) => window.__stores!.useViewerStore.getState().navLens[teamKey]?.agentContext,
      TEAM,
    ),
  ).toBe(true);

  // The chip's clear returns to the default list.
  await nav(page).getByRole("button", { name: "Clear Agent context" }).click();
  await expect(nav(page).getByTestId("left-nav-agent-context-chip")).toHaveCount(0);
  await expect(row(page, "CLAUDE.md")).toHaveCount(0);
  await expect(folderRow(page, "hydrated")).toBeVisible();
});

test("adding a file to an agent's context moves its row to the filter, with no toast and no tile change @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seed(page);
  await openTeam(page);
  await expand(page, "docs");
  await expect(row(page, "docs/guide.md")).toBeVisible();
  const before = await tiles(page);

  // AC 5: Barb takes docs/guide.md; the row leaves the default list...
  await editAgent(page, "add", "docs/guide.md");
  await expect(row(page, "docs/guide.md")).toHaveCount(0);
  // ...and the folder keeps what is still outside the set.
  await expect(folderRow(page, "architecture")).toBeVisible();
  await toggleFilter(page);
  await expect(row(page, "docs/guide.md")).toHaveCount(1);

  // Taking it out again moves it back.
  await editAgent(page, "remove", "docs/guide.md");
  await expect(row(page, "docs/guide.md")).toHaveCount(0);
  await toggleFilter(page);
  await expect(row(page, "docs/guide.md")).toBeVisible();

  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  expect(await tiles(page)).toBe(before);
});

test("while an agent's preview fails the default list hides nothing, and the filter says so @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seed(page, true);
  await openTeam(page);

  // AC 6: nothing hides on a guess.
  await expect(row(page, "CLAUDE.md")).toHaveCount(1);
  await expect(nav(page).getByTestId("left-nav-agent-context-note")).toHaveCount(0);
  await toggleFilter(page);
  await expect(nav(page).getByTestId("left-nav-agent-context-note")).toContainText(
    "Could not resolve agent context",
  );
  await expect(row(page, "CLAUDE.md")).toHaveCount(1);
  await expand(page, "docs");
  await expect(row(page, "docs/guide.md")).toHaveCount(1);
});

test("with an agent picked in For agent, every row shows (muted outside its set) @p0", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seed(page);
  await openTeam(page);
  await expect(row(page, "CLAUDE.md")).toHaveCount(0);

  // AC 7: the default hide is lifted while an agent is picked.
  await page.evaluate(
    ([teamKey, agentKey]) =>
      window.__stores!.useViewerStore.getState().setSelectedAgentContext(teamKey, { agentKey }),
    [TEAM, BARB] as const,
  );
  await expect(row(page, "CLAUDE.md")).toHaveCount(1);
  await expand(page, "docs");
  await expect(row(page, "docs/guide.md")).toBeVisible();

  // Unpicked, the hide is back.
  await page.evaluate(
    (teamKey) => window.__stores!.useViewerStore.getState().setSelectedAgentContext(teamKey, null),
    TEAM,
  );
  await expect(row(page, "CLAUDE.md")).toHaveCount(0);
});
