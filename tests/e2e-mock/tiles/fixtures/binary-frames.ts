// SPDX-License-Identifier: MIT
import type { Page, Route } from "@playwright/test";

/**
 * Serves binary files to the content frames of the app with tiles on: the app's own `fetch` of a
 * file's URL (a Word file's bytes, a PDF's length) and a PDF's frame navigation both land on a frame
 * host the mock has no server behind. `files` maps a file name to its bytes, or to `{claims}`, a
 * file that says it is that many bytes long and sends none (a file over a size gate, which the app
 * turns away from its header alone, without a 100 MB body through the test). Every request the page
 * makes to a host in `blocked` is refused and counted, so a spec can say none went out. Call
 * before the page loads.
 */
export async function serveBinaryFrames(
  page: Page,
  files: Record<string, Buffer | { claims: number }>,
  blocked: readonly string[] = [],
) {
  const refused: string[] = [];
  await page.route(
    (url) => blocked.includes(url.hostname),
    async (route: Route) => {
      refused.push(route.request().url());
      await route.abort();
    },
  );
  await page.route(
    (url) => url.hostname.startsWith("f-") && url.pathname.startsWith("/viewer/"),
    async (route: Route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop()!);
      const body = files[name];
      const cors = { "access-control-allow-origin": "*", "access-control-expose-headers": "*" };
      if (!body) return route.fulfill({ status: 404, headers: cors, body: "not found" });
      if ("claims" in body)
        return route.fulfill({
          status: 200,
          headers: { ...cors, "content-length": String(body.claims) },
          contentType: "application/octet-stream",
          body: "",
        });
      await route.fulfill({
        status: 200,
        headers: cors,
        contentType: name.endsWith(".pdf")
          ? "application/pdf"
          : "application/octet-stream",
        body,
      });
    },
  );
  return { refused };
}
