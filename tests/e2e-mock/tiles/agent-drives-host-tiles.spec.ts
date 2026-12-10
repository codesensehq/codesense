// SPDX-License-Identifier: MIT
import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, docPath, openFileTiles } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

test.beforeEach(({ page }) => skipForemanLanding(page));

const BRIDGE = "/src/shared/hooks/use-app-action-bridge.ts";
const HOST = "/src/features/dashboard/lib/tile-driver/host-driver.ts";

/** One engine request to the window, as `tile_read` / `tile_act` send it for a host tile. */
const host = (page: Page, tile: string, op: Record<string, unknown>) =>
  page.evaluate(
    async ([bridge, driver, tile, op]) => {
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

const NOTE = docKey("plan.md");

type Node = {
  ref: string;
  role: string;
  name?: string;
  text?: string;
  checked?: boolean;
  untrusted?: true;
  children?: Node[];
};
const flat = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);

/**
 * An agent drives a host-rendered tile (a Markdown docs tile) by its tile key, through the window's
 * bridge as the engine's `tile_read` / `tile_act` reach it: the tile's elements with refs, the
 * file's text untrusted and the host's chrome trusted, and a click by ref that the tile acts on.
 */
test("an agent reads a docs tile's elements and clicks its Source switch by ref @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openFileTiles(page, leaf(NOTE), { "plan.md": "# Plan\n\nBuy invoice paper.\n" });
  const body = page.locator(`[data-tile-body="${NOTE}"]`);
  // The tile may read the file before the page answers for it: tell it the file changed, as the
  // app's watcher does, until it shows.
  await expect
    .poll(
      async () => {
        await page.evaluate(async (path) => {
          const { useFileRefreshStore } = await import(
            /* @vite-ignore */ "/src/shared/stores/file-refresh-store.ts"
          );
          const { teamAllContextId } = await import(
            /* @vite-ignore */ "/src/shared/lib/context-model.ts"
          );
          useFileRefreshStore
            .getState()
            .bumpFileRefresh(
              teamAllContextId("codesense/docs", "getting-started") as string,
              new Set([path]),
            );
        }, docPath("plan.md"));
        return body.getByRole("heading", { name: "Plan" }).isVisible();
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toBe(true);

  expect(await host(page, NOTE, { kind: "describe" })).toMatchObject({
    shown: true,
    file: expect.stringMatching(/\/plan\.md$/),
  });
  const read = await host(page, NOTE, { kind: "snapshot" });
  const nodes = flat(read.elements as Node[]);
  // The file's text is upstream content; the tile's own chrome is the host's.
  expect(nodes.find((n) => n.role === "heading" && n.name === "Plan")?.untrusted).toBe(true);
  const source = nodes.find((n) => n.role === "radio" && n.name === "Source")!;
  expect(source).toMatchObject({ checked: false });
  expect(source.untrusted).toBeUndefined();
  expect(nodes.find((n) => n.role === "tab" && n.name === "plan.md")?.untrusted).toBeUndefined();

  const clicked = await host(page, NOTE, { kind: "act", action: "click", ref: source.ref });
  expect(clicked).toMatchObject({ status: "ok", target: { role: "radio", name: "Source" } });
  await expect(body.getByRole("radio", { name: "Source" })).toHaveAttribute("aria-checked", "true");
  await expect(body.locator(".cm-content")).toContainText("Buy invoice paper");

  // A ref from before the switch that names nothing now is refused, never guessed.
  const heading = nodes.find((n) => n.role === "heading")!;
  expect(await host(page, NOTE, { kind: "act", action: "click", ref: heading.ref })).toEqual({
    status: "stale",
    message: "stale: re-read",
  });
});
