// SPDX-License-Identifier: MIT
import { expect, type Page, type Route } from "@playwright/test";

import { viewerScript } from "../../../support/page-shim";

import { activeTeamKey, holdLayout, writeLayout } from "./app-layout";
import { evaluateRetried } from "./evaluate";
import type { SavedNode } from "./tile-host";

/**
 * File tiles in the app with tiles on (`?tiles=on`), on the team the app opens on.
 *
 * The mock backend serves no team content: `serveFiles` answers `read_file` for the files a spec
 * names, from the page, so a Markdown tile renders them. Content HTML has no mock viewer either
 * (the dev server answers 503): `serveHtmlFrames` serves each content frame a page carrying the
 * part of the app server's injected bridge a tile needs, the frame's focus report and its
 * forwarded shortcuts, signed with the frame's own token.
 */

export const TEAM_KEY = "codesense/docs:getting-started";
export const CONTENT_ROOT = "/mock/.codesense/users/4242/codesense-docs/getting-started/content";
export const STORES = {
  cells: "/src/shared/stores/tile-cell-tabs.ts",
  tabs: "/src/shared/tiling/tile-tabs.ts",
  focus: "/src/shared/stores/tile-focus.ts",
  keys: "/src/features/viewer/lib/tile-key-actions.ts",
  viewer: "/src/shared/stores/viewer-store.ts",
} as const;

/** A file tile's key, by its team-relative path. */
export const docKey = (path: string) => `doc:${TEAM_KEY}/${path}`;
/** The file's path on disk, by its team-relative path. */
export const docPath = (path: string) => `${CONTENT_ROOT}/${path}`;

/** A long Markdown file: a heading, then `lines` paragraphs each naming `word`. */
export const longMarkdown = (title: string, word: string, lines = 80) =>
  `# ${title}\n\n${Array.from({ length: lines }, (_, i) => `Paragraph ${i} about ${word}.`).join("\n\n")}\n`;

type InternalsWindow = Window & {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;
  };
};

/** Answers `read_file` for `files` (team-relative path → text) from the page. With
 *  `refuseWrites`, every write to one of them fails, so an edit stays unsaved: the editor saves
 *  a dirty buffer on blur, and a write refused keeps the buffer, and its unsaved mark, as it was. */
export async function serveFiles(
  page: Page,
  files: Record<string, string>,
  { refuseWrites = false }: { refuseWrites?: boolean } = {},
) {
  const byPath = Object.fromEntries(Object.entries(files).map(([p, text]) => [docPath(p), text]));
  await page.evaluate(
    ([byPath, refuseWrites]) => {
      const internals = (window as unknown as InternalsWindow).__TAURI_INTERNALS__;
      const invoke = internals.invoke.bind(internals);
      internals.invoke = (cmd, args, options) => {
        const path = args?.path;
        if (typeof path === "string" && path in byPath) {
          if (cmd === "read_file") return Promise.resolve(byPath[path]);
          if (cmd === "write_content_file" && refuseWrites)
            return Promise.reject(new Error(`write refused: ${path}`));
        }
        return invoke(cmd, args, options);
      };
    },
    [byPath, refuseWrites] as const,
  );
}

/** The bridge the app server injects into a content page, cut to what a tile hears: the frame's
 *  focus, and a modified key forwarded once the page has let it pass. */
const bridge = (token: string) => `<script>(function(){var t=${JSON.stringify(token)};
function post(m){m.token=t;window.parent.postMessage(m,"*")}
window.addEventListener("focus",function(){post({type:"codesense:frame-focus"})});
window.addEventListener("keydown",function(e){
if(!e.metaKey&&!e.ctrlKey)return;if(e.key==="Meta"||e.key==="Control")return;
setTimeout(function(){if(e.defaultPrevented)return;post({type:"codesense:shortcut",key:e.key,code:e.code,
metaKey:e.metaKey,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey,altKey:e.altKey,editorTarget:false,
textFieldTarget:false,altGraph:false})},0)});})();</script>`;

/** The app server's whole page shim (link clicks, forwarded keys, focus), signed by the frame's own
 *  token, for a page that talks to the host the way a live one does. */
const fullShim = (token: string) =>
  `<script>window.__codesenseProxy={token:${JSON.stringify(token)}};</script><script>${viewerScript("LINK_INTERCEPTOR_JS")}</script>`;

/** Serves each content frame `html`, with the bridge signed by the token its frame was minted
 *  with. `html` may be a function of the frame's file name, and with `fullShim` the frame gets
 *  the app server's whole page shim, not the cut one. Call before the page loads. */
export async function serveHtmlFrames(
  page: Page,
  html: string | ((file: string) => string),
  options: { fullShim?: boolean } = {},
) {
  const tokens = new Map<string, string>();
  await page.route(
    (url) => url.pathname === "/__mock-frames",
    async (route: Route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch();
      const frame = (await response.json()) as { origin: string; token: string };
      tokens.set(new URL(frame.origin).host, frame.token);
      await route.fulfill({ response, json: frame });
    },
  );
  await page.route(
    (url) => url.hostname.startsWith("f-") && url.pathname.startsWith("/viewer/"),
    async (route: Route) => {
      const { host, pathname } = new URL(route.request().url());
      const token = tokens.get(host) ?? "";
      const body = typeof html === "string" ? html : html(decodeURIComponent(pathname.split("/").pop()!));
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html><html><head>${options.fullShim ? fullShim(token) : bridge(token)}</head><body>${body}</body></html>`,
      });
    },
  );
}

/** The app on `tree`, with `files` served and the window holding the team's layout. */
export async function openFileTiles(
  page: Page,
  tree: SavedNode,
  files: Record<string, string>,
  { before, refuseWrites }: { before?: () => Promise<void>; refuseWrites?: boolean } = {},
) {
  await page.setViewportSize({ width: 1600, height: 950 });
  await before?.();
  await page.goto("/?tiles=on");
  await expect.poll(() => activeTeamKey(page), { timeout: 60_000 }).toBe(TEAM_KEY);
  await serveFiles(page, files, { refuseWrites });
  await holdLayout(page, TEAM_KEY);
  await writeLayout(page, TEAM_KEY, tree);
}

/** Presses `key` with the platform's command modifier, as the app reads the platform: ⌘ on a
 *  Mac, Ctrl elsewhere (the Chromium project's browser reads as Windows). */
export async function pressMod(page: Page, key: string) {
  const mac = await page.evaluate(() => navigator.platform.startsWith("Mac"));
  await page.keyboard.press(`${mac ? "Meta" : "Control"}+${key}`);
}

/** The keys of the tabs in each of the team's cells. */
export const cellTabs = (page: Page) =>
  evaluateRetried(
    page,
    async ([cells, teamKey]) => {
      const { cellsOfTeam, useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const byCell = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey) as Map<
        string,
        { keys: string[]; active: string }
      >;
      return Object.fromEntries([...byCell].map(([cell, tabs]) => [cell, tabs.keys]));
    },
    [STORES.cells, TEAM_KEY] as const,
  );

/** The cell's tabs and its active one. */
export const tabsOfCell = (page: Page, cell: string) =>
  evaluateRetried(
    page,
    async ([cells, tabs, teamKey, cell]) => {
      const { cellsOfTeam, useTileCellTabs } = await import(/* @vite-ignore */ cells);
      const { tabsOf } = await import(/* @vite-ignore */ tabs);
      const byCell = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
      const { keys, active } = tabsOf(byCell, cell) as { keys: string[]; active: string };
      return { keys, active };
    },
    [STORES.cells, STORES.tabs, TEAM_KEY, cell] as const,
  );

/** The team's focused tile, as the tile-focus store holds it. */
export const focusedCell = (page: Page) =>
  evaluateRetried(
    page,
    async ([focus, teamKey]) => {
      const { useTileFocus } = await import(/* @vite-ignore */ focus);
      return (useTileFocus.getState().byTeam[teamKey]?.focused ?? null) as string | null;
    },
    [STORES.focus, TEAM_KEY] as const,
  );

/** The team's tree as the window holds it, serialized. */
export const shownTree = (page: Page) =>
  evaluateRetried(
    page,
    async ([store, teamKey]) => {
      const { useViewerStore } = await import(/* @vite-ignore */ store);
      return JSON.stringify(useViewerStore.getState().foregroundLayout[teamKey]?.root ?? null);
    },
    [STORES.viewer, TEAM_KEY] as const,
  );

/** The shown frame of `cell`: each tab's body draws one, and only the shown body is visible. */
export const shownFrame = (page: Page, cell: string) =>
  page.locator(`[data-tile-body][data-tile-shown="true"] [data-tile-frame="${cell}"]`);
