// SPDX-License-Identifier: MIT
import { expect, it } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error The lint is an executable JS module.
import { check, lowered, valueCounts } from "./check-design-values.mjs";

it("counts one-off font sizes and radii, not tokens or other brackets", () => {
  expect(
    valueCounts(
      'cn("text-[11.5px] rounded-[5px] rounded-tl-[2px] text-2xs rounded-md w-[11px] text-[var(--x)]")',
    ),
  ).toEqual({ "text-[11.5px]": 1, "rounded-[5px]": 1, "rounded-tl-[2px]": 1 });
});

it("allows a count to fall and never to rise, and lowers the baseline to what fell", () => {
  const root = mkdtempSync(join(tmpdir(), "design-values-"));
  try {
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "scripts"));
    writeFileSync(
      join(root, "scripts/design-values.allow.json"),
      JSON.stringify({ "src/a.tsx": { "text-[13px]": 2 } }),
    );
    writeFileSync(join(root, "src/a.tsx"), '"text-[13px] text-[13px] rounded-[5px]"');
    expect(check(root)).toEqual([expect.stringContaining("rounded-[5px]: 0 → 1")]);
    writeFileSync(join(root, "src/a.tsx"), '"text-[13px] text-2xs"');
    expect(check(root)).toEqual([]);
    expect(lowered(root)).toEqual({ "src/a.tsx": { "text-[13px]": 1 } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
