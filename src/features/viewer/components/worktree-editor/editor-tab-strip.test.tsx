// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";

import { EditorTabStrip } from "./editor-tab-strip";

/** The `styles/tile-focus.css` declarations of `prop` that match `el`, last rule winning. */
function declared(el: Element, prop: string): string | undefined {
  const css = readFileSync("src/styles/tile-focus.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  let value: string | undefined;
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const at = body.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`));
    if (at && el.matches(selector.trim())) value = at[1].trim();
  }
  return value;
}

describe("EditorTabStrip", () => {
  it("draws the active tab as a tile's: a raised fill in an even ring, no edge line", () => {
    render(
      <TooltipProvider>
        <EditorTabStrip
          tabs={["/wt/a.ts", "/wt/b.ts"]}
          active="/wt/a.ts"
          states={new Map()}
          rootPath="/wt"
          onActivate={vi.fn()}
          onClose={vi.fn()}
        />
      </TooltipProvider>,
    );
    const active = screen.getByRole("tab", { selected: true });
    const other = screen.getByRole("tab", { selected: false });
    expect(active).toBe(screen.getByTestId("worktree-tab-a.ts"));
    expect(declared(active, "background-color")).toBe("var(--theme-surface-viewer-raised)");
    expect(declared(active, "box-shadow")).toBe(
      "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 15%, transparent)",
    );
    expect(declared(other, "box-shadow")).toBeUndefined();
    expect(active.className).toMatch(/(^|\s)rounded-\[6px\](\s|$)/);
    expect(active.className).not.toMatch(/shadow-|border-[trbl]\b/);
  });
});
