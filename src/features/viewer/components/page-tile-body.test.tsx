// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  __resetVirtualTabsForTest,
  registerVirtualTab,
} from "@/shared/lib/virtual-viewer-registry";

import { PageTileBody } from "./page-tile-body";

const publishing = vi.hoisted(() => ({ on: true }));
vi.mock("@/features/dashboard-publishing/dashboards-virtual-tab", () => ({
  dashboardPublishingFallback: (path: string) =>
    path === "virtual://dashboards" && !publishing.on
      ? () => createElement("p", null, "Dashboards are off")
      : null,
}));

const context = { visible: true, reportLoading: () => {} };
const place = { orgRoot: "/home/me/org", team: { org: "acme", team: "core" } };

afterEach(() => {
  __resetVirtualTabsForTest();
  publishing.on = true;
});

describe("PageTileBody", () => {
  it("draws the page its key names, as the viewer drew its tab", () => {
    const seen: { filePath: string; teamContentPath: string }[] = [];
    registerVirtualTab("virtual://inbox-message", "Message", (props) => {
      seen.push(props);
      return createElement("p", null, "Message page");
    });
    render(
      createElement(PageTileBody, {
        tileKey: "page:inbox-message/acme/mail/7/Ada%2520Lovelace",
        context,
        place,
      }),
    );
    expect(screen.getByText("Message page")).toBeTruthy();
    expect(seen.at(-1)).toMatchObject({
      filePath: "virtual://inbox-message/acme/mail/7/Ada%20Lovelace",
      teamContentPath: expect.stringContaining("core"),
    });
  });

  it("draws the Dashboards fallback when publishing is off", () => {
    publishing.on = false;
    render(createElement(PageTileBody, { tileKey: "page:dashboards", context, place }));
    expect(screen.getByText("Dashboards are off")).toBeTruthy();
  });

  it("says so when no page is registered at the path", () => {
    render(createElement(PageTileBody, { tileKey: "page:nowhere", context, place }));
    expect(screen.getByRole("status").textContent).toBe("This page isn't available.");
  });
});
