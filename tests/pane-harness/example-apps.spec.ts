// SPDX-License-Identifier: MIT
// The app template (starter) and the app built from it by following "Make a CodeSense app in 5
// minutes" (github-prs), each against its own synthetic fixtures: rows read only through the
// app's read tools, the view it publishes for tile_read, the view action agents drive it with,
// and a package an agent can copy.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

import { expect, test, type MountedPane, type PaneFixtures } from "./harness";
import { expectNoTokenIn } from "./mcp-fixtures";

const APPS = "codesense-docs/getting-started/content/examples/apps";

interface Example {
  id: string;
  tile: string;
  collection: string;
  /** The view action that selects a row, and its args for the row with id `rowId`. */
  open: { action: string; args: Record<string, unknown>; rowId: string };
  rows: string[];
  /** Runs the verb from the tile's own controls on the row `rowId`; `call` is what the verb gets. */
  verb: {
    rowId: string;
    run: (pane: MountedPane) => Promise<void>;
    call: { verb: string; args: Record<string, unknown> };
    shown: RegExp;
  };
}

const EXAMPLES: Example[] = [
  {
    id: "starter",
    tile: "tiles/items.html",
    collection: "starter-items",
    open: { action: "starter.open", args: { id: "it-2" }, rowId: "it-2" },
    rows: ["it-1", "it-2", "it-3"],
    verb: {
      rowId: "it-1",
      run: (pane) => pane.frame.getByRole("button", { name: "Mark done" }).click(),
      call: { verb: "starter.done", args: { id: "it-1" } },
      shown: /Marked done/,
    },
  },
  {
    id: "github-prs",
    tile: "tiles/pulls.html",
    collection: "github-prs-pulls",
    open: { action: "github-prs.open", args: { number: 41 }, rowId: "41" },
    rows: ["42", "41", "38"],
    verb: {
      rowId: "42",
      run: async (pane) => {
        await pane.frame.getByRole("textbox", { name: "Comment on #42" }).fill("Looks good to me.");
        await pane.frame.getByRole("button", { name: "Comment" }).click();
      },
      call: {
        verb: "github-prs.comment",
        args: { owner: "example-org", repo: "example-repo", number: 42, body: "Looks good to me." },
      },
      shown: /Commented on #42/,
    },
  },
];

type Call = [string, any];
const calls = (pane: MountedPane) =>
  pane.page.evaluate(() => (window as any).calls as Call[]) as Promise<Call[]>;
const lastView = async (pane: MountedPane, collection: string) =>
  (await calls(pane))
    .filter((c) => c[0] === "app_view" && c[1].view?.collection === collection)
    .map((c) => c[1].view)
    .pop();

for (const ex of EXAMPLES) {
  const dir = join(APPS, ex.id);
  const manifest = parse(readFileSync(join(dir, "app.yaml"), "utf8"));
  const readTools: string[] = manifest.read_tools;
  /** The package's read fixtures as the harness's appReads: one file per read tool. */
  const appReads = Object.fromEntries(
    readdirSync(join(dir, "fixtures"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => [
        f.replace(/\.json$/, ""),
        JSON.parse(readFileSync(join(dir, "fixtures", f), "utf8")),
      ]),
  );
  /** The package's verb answers as the harness's appCalls: one file per verb. */
  const appCalls = Object.fromEntries(
    readdirSync(join(dir, "fixtures", "verbs")).map((f) => [
      f.replace(/\.json$/, ""),
      JSON.parse(readFileSync(join(dir, "fixtures", "verbs", f), "utf8")),
    ]),
  );
  const mount = (mountPane: (path: string, f?: PaneFixtures) => Promise<MountedPane>) =>
    mountPane(join(dir, ex.tile), {
      theme: { scheme: "light" },
      width: 900,
      height: 600,
      appReads,
      appCalls,
    } as PaneFixtures);

  test(`${ex.id}: lists the fixture rows and publishes exactly what it shows`, async ({
    mountPane,
  }) => {
    const pane = await mount(mountPane);
    const items = pane.frame.locator("#list li[role=option]");
    await expect(items).toHaveCount(ex.rows.length);
    const shown = await items.evaluateAll((lis) => lis.map((li) => (li as HTMLElement).dataset.id));
    expect(shown).toEqual(ex.rows);

    const view = await lastView(pane, ex.collection);
    expect(view.rows.map((r: { id: string }) => r.id)).toEqual(ex.rows);
    // Every published key is the row id or a field the collection declares.
    const fields = Object.keys(manifest.collections[ex.collection].fields);
    for (const row of view.rows)
      for (const key of Object.keys(row)) expect(["id", ...fields]).toContain(key);

    const all = await calls(pane);
    expect(all.some((c) => c[0] === "mcp_call" || c[0] === "mcp_tools")).toBe(false);
    for (const read of all.filter((c) => c[0] === "app_read"))
      expect(readTools).toContain(read[1].tool);
  });

  test(`${ex.id}: an agent selects a row with its view action`, async ({ mountPane }) => {
    const pane = await mount(mountPane);
    await expect(pane.frame.locator("#list li[role=option]")).toHaveCount(ex.rows.length);
    expect(await pane.act(ex.open.action, ex.open.args)).toEqual({ ok: true });
    await expect(pane.frame.locator(`#list li[data-id="${ex.open.rowId}"]`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect((await lastView(pane, ex.collection)).selected).toBe(ex.open.rowId);
  });

  test(`${ex.id}: its verb runs from the tile, with the declared args only`, async ({
    mountPane,
  }) => {
    const pane = await mount(mountPane);
    await pane.frame.locator(`#list li[data-id="${ex.verb.rowId}"]`).click();
    await ex.verb.run(pane);
    await expect(pane.frame.locator("#state")).toHaveText(ex.verb.shown);
    const made = (await calls(pane))
      .filter((c) => c[0] === "app_call")
      .map((c) => ({ verb: c[1].verb, args: c[1].args }));
    expect(made).toEqual([ex.verb.call]);
  });

  test(`${ex.id}: a read error shows words to act on, never the engine's message`, async ({
    mountPane,
  }) => {
    const failing = Object.fromEntries(
      readTools.map((tool) => [
        tool,
        [{ results: [{ status: "error", error: "needs-login", message: "engine text" }] }],
      ]),
    );
    const pane = await mountPane(join(dir, ex.tile), {
      theme: { scheme: "light" },
      appReads: failing,
    } as PaneFixtures);
    await expect(pane.frame.locator("#state")).toContainText("Log in");
    await expect(pane.frame.locator("body")).not.toContainText("engine text");
  });

  test(`${ex.id}: the package is one an agent can copy`, async () => {
    const source = expectNoTokenIn(join(dir, ex.tile));
    expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|mcp\.call/);
    expect(source).toContain('<meta name="codesense:capabilities" content="apps:tile" />');
    expect(manifest.app).toBe(ex.id);
    expect(manifest.how_to).toBeTruthy();
    for (const name of Object.keys(manifest.collections))
      expect(name.startsWith(`${ex.id}-`)).toBe(true);
    for (const tile of manifest.tiles)
      for (const name of Object.keys(tile.actions)) expect(name.startsWith(`${ex.id}.`)).toBe(true);
    // One verb, reaching a write tool the read list never names.
    const verbs = Object.entries<{ tool: string }>(manifest.verbs);
    expect(verbs).toHaveLength(1);
    for (const [name, verb] of verbs) {
      expect(name.startsWith(`${ex.id}.`)).toBe(true);
      expect(readTools).not.toContain(verb.tool);
    }
  });
}
