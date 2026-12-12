// SPDX-License-Identifier: MIT
// @vitest-environment node
// The injected bundle (dashboard_kit/tile-driver.min.js) is built from this folder: a change here
// without `pnpm build:tile-driver` would ship the old driver.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("the committed tile driver bundle matches its sources", () => {
  const out = execFileSync(process.execPath, ["scripts/build-tile-driver.mjs", "--check"], {
    encoding: "utf8",
  });
  expect(out).toContain("Tile driver bundle current");
}, 30_000);
