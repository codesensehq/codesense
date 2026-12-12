// SPDX-License-Identifier: MIT
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { declared } from "@/test/declared-css";

import { EditorTabStrip } from "./editor-tab-strip";

/** What `styles/tile-focus.css` declares for `prop` on `el`. */
const focusCss = (el: Element, prop: string) => declared("src/styles/tile-focus.css", el, prop);

/** The strip with a.ts active, in a tile frame that holds the focus when `focused`. */
function renderStrip(focused: boolean) {
  render(
    <TooltipProvider>
      <div className="cs-tile-frame" data-tile-focused={focused ? "" : undefined}>
        <EditorTabStrip
          tabs={["/wt/a.ts", "/wt/b.ts"]}
          active="/wt/a.ts"
          states={new Map()}
          rootPath="/wt"
          onActivate={vi.fn()}
          onClose={vi.fn()}
        />
      </div>
    </TooltipProvider>,
  );
  return {
    active: screen.getByRole("tab", { selected: true }),
    other: screen.getByRole("tab", { selected: false }),
  };
}

describe("EditorTabStrip", () => {
  afterEach(() => document.documentElement.classList.remove("dark"));

  it("draws the active tab as a tile's: a raised fill in an even ring, no edge line", () => {
    document.documentElement.classList.add("dark");
    const { active, other } = renderStrip(false);
    expect(active).toBe(screen.getByTestId("worktree-tab-a.ts"));
    expect(focusCss(active, "background-color")).toBe("var(--cs-tab-fill)");
    expect(focusCss(active, "box-shadow")).toBe("var(--cs-tab-ring)");
    expect(focusCss(active, "--cs-tab-fill")).toBe("var(--theme-surface-viewer-raised)");
    expect(focusCss(active, "--cs-tab-ring")).toBe(
      "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 15%, transparent)",
    );
    expect(focusCss(other, "box-shadow")).toBeUndefined();
    expect(active.className).toMatch(/(^|\s)rounded-\[6px\](\s|$)/);
    expect(active.className).not.toMatch(/shadow-|border-[trbl]\b/);
  });

  it("marks its active tab with the focus line inside the focused tile, and no other tab", () => {
    document.documentElement.classList.add("dark");
    const { active, other } = renderStrip(true);
    expect(focusCss(active, "box-shadow")).toBe("var(--cs-tab-ring)");
    expect(focusCss(active, "--cs-edge-bar")).toBe("var(--ring)");
    expect(active.classList).toContain("cs-edge-bar-bottom");
    expect(focusCss(active, "--cs-tab-fill")).toBe("var(--theme-surface-viewer-raised)");
    expect(focusCss(other, "--cs-tab-ring")).toBeUndefined();
    expect(focusCss(other, "box-shadow")).toBeUndefined();
    expect(focusCss(other, "--cs-edge-bar")).toBeUndefined();
  });

  it("rings the active tab at full contrast in a light theme", () => {
    const { active } = renderStrip(false);
    expect(focusCss(active, "--cs-tab-fill")).toBe("var(--background)");
    expect(focusCss(active, "--cs-tab-ring")).toBe(
      "inset 0 0 0 1px color-mix(in srgb, var(--foreground) 70%, transparent)",
    );
  });
});
