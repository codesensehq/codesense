// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const covered = vi.hoisted(() => ({
  groups: [] as { cell: string; name: string }[],
  uncover: vi.fn(),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  coveredGroupsOf: () => covered.groups,
  uncoverGroup: covered.uncover,
}));

import { coverChipText, TileCoverChip } from "./tile-cover-chip";

const TEAM = "acme:default";
const SPEC = "doc:acme:default/spec.md";
const MAIL = "doc:acme:default/gmail.md";
const NOTES = "doc:acme:default/notes.md";

afterEach(() => {
  covered.groups = [];
  vi.clearAllMocks();
});

describe("coverChipText", () => {
  it("names the covered group, and +N for the rest", () => {
    expect(coverChipText("Calm Fox", 0)).toBe("covering Calm Fox");
    expect(coverChipText("Calm Fox", 2)).toBe("covering Calm Fox +2");
  });
});

describe("TileCoverChip", () => {
  it("draws nothing while the group covers nothing", () => {
    const { container } = render(<TileCoverChip scopeId={TEAM} cell={SPEC} />);
    expect(container.firstChild).toBeNull();
  });

  it("names the newest covered group, never a tab or who waits there, and uncovers it on a click", () => {
    covered.groups = [
      { cell: MAIL, name: "Calm Fox" },
      { cell: NOTES, name: "Swift Reef" },
    ];
    render(<TileCoverChip scopeId={TEAM} cell={SPEC} />);
    const chip = screen.getByRole("button", { name: /^covering Calm Fox \+1\. Uncover Calm Fox$/ });
    expect(chip.textContent).toBe("covering Calm Fox +1");
    expect(chip.textContent).not.toMatch(/gmail|needs you/);
    fireEvent.click(chip);
    expect(covered.uncover).toHaveBeenCalledWith(TEAM, SPEC, MAIL);
  });
});
