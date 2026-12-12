// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { skipForemanLanding } from "./fixtures/app-layout";
import { docKey, docPath, openFileTiles, shownFrame, shownTree } from "./fixtures/file-tiles";
import { leaf } from "./fixtures/tile-host";

type Request = { op: string; args: Record<string, string> };
const requests = JSON.parse(readFileSync("tests/fixtures/file-requests.json", "utf8")) as Record<
  "writer" | "renamed" | "show" | "export",
  Request
>;

test.beforeEach(({ page }) => skipForemanLanding(page));

/**
 * What an agent's file tools do to an open tile, from the request the Rust handler sends to what
 * the person sees. The requests are the ones in `tests/fixtures/file-requests.json`, which the
 * Rust tests pin to the handler's own payloads, delivered on the event the window listens to
 * (`named-workspaces:request`) and answered through `resolve_named_workspace_request`. Only the
 * Rust handler itself is out of the run; everything from the event on is the app's own code.
 */

const NOTE = docKey("note.md");
const RENAMED = docKey("renamed.md");
const PATH = docPath("note.md");
const RENAMED_PATH = docPath("renamed.md");
const COPY_PATH = docPath("note copy.md");
const ORG = "codesense/docs";
const TEAM = "getting-started";
const START = "# Note\n\nThe first paragraph.\n";
const AGENT_WROTE = "# Note\n\nWritten by the agent.\n";
const AGENT = requests.writer.args.name;
const MINE = "Mine ";

type Bus = {
  __emitTauri: (event: string, payload: unknown) => void;
  __replies: { requestId: string; result: unknown; error: string | null }[];
  __fs: { disk: Record<string, string> };
};

/** Before the page loads: keeps each event listener by name, so the spec can emit an event as the
 *  host does, and records the replies the window sends back for a request. */
const captureBus = (page: Page) =>
  page.addInitScript(() => {
    type Internals = {
      invoke: (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;
      runCallback: (id: number, payload: unknown) => void;
    };
    const bus = window as unknown as Bus;
    const handlers = new Map<string, number[]>();
    let inner: Internals | undefined;
    bus.__replies = [];
    bus.__emitTauri = (event, payload) => {
      for (const handler of handlers.get(event) ?? [])
        inner?.runCallback(handler, { event, id: handler, payload });
    };
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => inner,
      set: (value: Internals) => {
        const invoke = value.invoke.bind(value);
        value.invoke = (cmd, args, options) => {
          if (cmd === "plugin:event|listen" && typeof args?.event === "string")
            handlers.set(args.event, [...(handlers.get(args.event) ?? []), Number(args.handler)]);
          if (cmd === "hold_named_workspace_request") return Promise.resolve();
          if (cmd === "resolve_named_workspace_request") {
            bus.__replies.push({
              requestId: String(args?.requestId),
              result: args?.result,
              error: (args?.error as string | null) ?? null,
            });
            return Promise.resolve();
          }
          return invoke(cmd, args, options);
        };
        inner = value;
      },
    });
  });

/** A disk the page owns, laid over the files the spec serves: reads answer from it, the app's
 *  writes land on it. The wrapper goes on outermost, once, so it answers before `serveFiles`. */
const setDisk = (page: Page, disk: Record<string, string>) =>
  page.evaluate((disk) => {
    const bus = window as unknown as Bus & {
      __TAURI_INTERNALS__: {
        invoke: (c: string, a?: Record<string, unknown>, o?: unknown) => Promise<unknown>;
      };
    };
    if (bus.__fs) {
      Object.assign(bus.__fs.disk, disk);
      return;
    }
    bus.__fs = { disk: { ...disk } };
    const internals = bus.__TAURI_INTERNALS__;
    const invoke = internals.invoke.bind(internals);
    internals.invoke = (cmd, args, options) => {
      const p = args?.path;
      if (typeof p === "string" && p in bus.__fs.disk) {
        if (cmd === "read_file") return Promise.resolve(bus.__fs.disk[p]);
        if (cmd === "write_content_file") {
          bus.__fs.disk[p] = String(args?.content);
          return Promise.resolve();
        }
      }
      return invoke(cmd, args, options);
    };
  }, disk);

/** One request as the Rust handler sends it: `{requestId, op, args}`. Returns the window's reply. */
async function deliver(page: Page, request: { op: string; args: object }, id: string) {
  await page.evaluate(
    ([request, id]) =>
      (window as unknown as Bus).__emitTauri("named-workspaces:request", {
        requestId: id,
        ...request,
      }),
    [request, id] as const,
  );
  await expect
    .poll(() =>
      page.evaluate(
        (id) => (window as unknown as Bus).__replies.some((r) => r.requestId === id),
        id,
      ),
    )
    .toBe(true);
  return page.evaluate(
    (id) => (window as unknown as Bus).__replies.find((r) => r.requestId === id),
    id,
  );
}

/** The fixture's request with its paths replaced by the file's real ones: the field names stay. */
const writerFor = (path: string) => ({
  op: requests.writer.op,
  args: { ...requests.writer.args, path },
});

/** The file changes on disk and the app is told, as its watcher does. */
const writeOutside = (page: Page, path: string, text: string) =>
  page.evaluate(
    async ([path, text, org, team]) => {
      (window as unknown as Bus).__fs.disk[path] = text;
      const { useFileRefreshStore } = await import(
        /* @vite-ignore */ "/src/shared/stores/file-refresh-store.ts"
      );
      const { teamAllContextId } = await import(
        /* @vite-ignore */ "/src/shared/lib/context-model.ts"
      );
      useFileRefreshStore
        .getState()
        .bumpFileRefresh(teamAllContextId(org, team) as string, new Set([path]));
    },
    [path, text, ORG, TEAM] as const,
  );

async function open(page: Page) {
  await captureBus(page);
  await openFileTiles(page, leaf(NOTE), { "note.md": START });
  await setDisk(page, { [PATH]: START });
  await expect(shownFrame(page, NOTE).getByText("The first paragraph.")).toBeVisible({
    timeout: 30_000,
  });
}

test("a clean tile's footer names the agent whose file tool wrote the file @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  const frame = shownFrame(page, NOTE);
  const reply = await deliver(page, writerFor(PATH), "w1");
  expect(reply).toMatchObject({ result: { ok: true }, error: null });
  await writeOutside(page, PATH, AGENT_WROTE);
  await expect(frame.getByText("Written by the agent.")).toBeVisible();
  await expect(frame.getByTestId("file-tile-updated")).toHaveText(
    new RegExp(`^Updated by ${AGENT} · just now$`),
  );
});

test("a dirty tile's bar names the agent, and not outside CodeSense @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  const frame = shownFrame(page, NOTE);
  await frame.getByRole("radio", { name: "Source" }).click();
  await expect(frame.locator(".cm-content")).toContainText("The first paragraph.");
  await frame.locator(".cm-content").click();
  await page.keyboard.press("Home");
  await page.keyboard.type(MINE);
  await expect(frame.getByTestId("file-save-state")).toHaveAttribute("data-state", "edited");

  await deliver(page, writerFor(PATH), "w2");
  await writeOutside(page, PATH, AGENT_WROTE);
  const bar = frame.getByTestId("outside-change-bar");
  await expect(bar).toContainText(AGENT);
  await expect(bar).not.toContainText("outside CodeSense");
});

test("file.renamed moves the open tab to the new path, with its content @p1", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page);
  // Rust has renamed the file on disk; the window is told, as `file_rename` does.
  await setDisk(page, { [RENAMED_PATH]: START });
  const { op, args } = requests.renamed;
  const reply = await deliver(page, { op, args: { ...args, from: PATH, to: RENAMED_PATH } }, "r1");
  expect(reply).toMatchObject({ result: { followed: true }, error: null });
  await expect.poll(async () => await shownTree(page)).toContain(RENAMED);
  expect(await shownTree(page)).not.toContain(`"${NOTE}"`);
  await expect(shownFrame(page, RENAMED).getByText("The first paragraph.")).toBeVisible();
});

test("file_duplicate tells the window only who wrote the copy: nothing opens @p1", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page);
  await setDisk(page, { [COPY_PATH]: START });
  const reply = await deliver(page, writerFor(COPY_PATH), "d1");
  expect(reply).toMatchObject({ result: { ok: true }, error: null });
  // The tool sends no open request for the copy (the agent opens it with tile_open): the tile
  // that was open stays the only one.
  await expect(shownFrame(page, NOTE).getByText("The first paragraph.")).toBeVisible();
  expect(await shownTree(page)).not.toContain("note copy");
});
