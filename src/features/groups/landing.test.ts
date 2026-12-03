// SPDX-License-Identifier: MIT
import { readFileSync } from "fs";
import { join, resolve } from "path";
import { describe, expect, it } from "vitest";

import { landTile } from "./landing";

interface Case {
  name: string;
  tree: Parameters<typeof landTile>[0]["tree"];
  ref: string;
  fileOrg: string;
  caller: string | null;
  pins: string[];
  expect: unknown;
}

const FIXTURE = join(resolve(__dirname, "../../.."), "tests/fixtures/tile-landing.json");
const { cases } = JSON.parse(readFileSync(FIXTURE, "utf8")) as { cases: Case[] };

describe("landTile runs the shared landing cases", () => {
  it("reads every case", () => {
    expect(cases.length).toBeGreaterThan(0);
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const { tree, ref, fileOrg, caller, pins } = c;
    expect(landTile({ tree, ref, fileOrg, caller, pins })).toEqual(c.expect);
  });
});
