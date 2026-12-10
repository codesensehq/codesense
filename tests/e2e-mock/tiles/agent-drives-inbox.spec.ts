// SPDX-License-Identifier: MIT
import fs from "node:fs";

import { expect, test } from "./fixtures/terminal-renderer";

import { activeTeamKey, holdLayout, writeLayout } from "./fixtures/app-layout";
import { leaf } from "./fixtures/tile-host";

const BRIDGE = "/src/shared/hooks/use-app-action-bridge.ts";
const HOST = "/src/features/dashboard/lib/tile-driver/host-driver.ts";
const host = (page: any, tile: string, op: Record<string, unknown>) =>
  page.evaluate(
    async ([bridge, driver, tile, op]: string[] | any) => {
      const { runAppActionRequest } = await import(/* @vite-ignore */ bridge);
      const { setHostDriverTiming } = await import(/* @vite-ignore */ driver);
      setHostDriverTiming({ highlightMs: 0, charMs: 0, longTextMs: 0, settleMs: 50 });
      let answer: unknown;
      await runAppActionRequest(
        { requestId: "spec", tile, kind: "host", op },
        async (_: string, ok: boolean, error: string | null, result: unknown) => {
          answer = ok ? result : { error };
        },
      );
      return answer as any;
    },
    [BRIDGE, HOST, tile, op] as const,
  );

const INBOX = "inbox:acme/widgets";
const KIT = /^(chat\.js|chat\.css|kit\.js|kit-core\.js|kit\.css|tokens\.css|tile-driver\.js)$/;

/**
 * An agent names the Inbox tile by its key; its body holds the Inbox's built-in page in a frame,
 * so the window says which frame, and the agent reads and acts in that frame's own tile driver:
 * here it opens a conversation by ref.
 */
test("an agent opens a conversation in the Inbox tile by ref @p1", async ({ page }) => {
  const html = fs
    .readFileSync("src/features/shell/right-pane/__fixtures__/inbox-pane.html", "utf8")
    .replace(
      "<head>",
      '<head><script src="/kit/v1/tile-driver.js"></script><meta name="codesense:surface" content="inbox"><link rel="stylesheet" href="/kit/v1/tokens.css"><link rel="stylesheet" href="/kit/v1/kit.css"><script src="/kit/v1/kit.js"></script>',
    );
  expect((await page.request.put("/__mock-panes/default/inbox", { data: html })).status()).toBe(
    204,
  );
  await page.route("**/kit/v1/**", async (route) => {
    const name = new URL(route.request().url()).pathname.slice("/kit/v1/".length);
    if (!KIT.test(name)) return route.continue();
    const file = name === "tile-driver.js" ? "tile-driver.min.js" : name;
    await route.fulfill({
      contentType: name.endsWith("css") ? "text/css" : "text/javascript",
      body: fs.readFileSync(`src-tauri/src/http/routes/dashboard_kit/${file}`),
    });
  });
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team&tiles=on");
  await expect.poll(() => activeTeamKey(page)).toBe("acme/widgets:default");
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.__stores?.useViewerStore.getState().stateLoaded)),
    )
    .toBe(true);
  await holdLayout(page, "acme/widgets:default");
  await writeLayout(page, "acme/widgets:default", leaf(INBOX));
  await expect(page.locator(`[data-tile-body="${INBOX}"]`)).toHaveAttribute(
    "data-tile-shown",
    "true",
  );
  const facts = await host(page, INBOX, { kind: "describe" });
  expect(facts).toMatchObject({ shown: true, frameId: expect.any(String) });
  const drive = (op: Record<string, unknown>) =>
    page.evaluate(
      async ([bridge, frameId, op]: any) => {
        const { runAppActionRequest } = await import(/* @vite-ignore */ bridge);
        let answer: unknown;
        await runAppActionRequest(
          { requestId: "spec", frameId, kind: "drive", op },
          async (_: string, ok: boolean, error: string | null, result: unknown) => {
            answer = ok ? result : { error };
          },
        );
        return answer as any;
      },
      [BRIDGE, facts.frameId, op] as const,
    );
  type Node = { ref: string; role: string; name?: string; children?: Node[] };
  const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
  await expect
    .poll(
      async () =>
        flat((await drive({ kind: "snapshot" })).elements ?? []).filter((n) => n.role === "option")
          .length,
    )
    .toBeGreaterThan(0);
  const rows = flat((await drive({ kind: "snapshot" })).elements).filter(
    (n) => n.role === "option",
  );
  const lead = rows.find((n) => n.name?.startsWith("Login timeout lead"))!;
  const opened = await drive({ kind: "act", action: "click", ref: lead.ref });
  expect(opened).toMatchObject({ status: "ok", target: { role: "option" } });
  const after = flat(opened.elements);
  expect(after.find((n) => n.ref === lead.ref)).toMatchObject({ selected: true });
});
