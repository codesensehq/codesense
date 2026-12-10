// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const covered = vi.hoisted(() => ({
  groups: [] as { cell: string; tabs: { keys: string[]; active: string } }[],
  waiting: [] as string[],
  uncover: vi.fn(),
}));
vi.mock("@/features/viewer/lib/tile-span-stack", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-span-stack")>()),
  coveredBy: () => covered.groups.map((group, step) => ({ group, step })),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileLayoutOf: () => ({ tree: null, cells: new Map() }),
  uncoverGroup: covered.uncover,
}));
vi.mock("@/features/viewer/lib/agent-waiting", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/agent-waiting")>()),
  useWaitingAgentKeys: () => covered.waiting,
}));

import { coverChipText, TileCoverChip } from "./tile-cover-chip";

const TEAM = "acme:default";
const SPEC = "doc:acme:default/spec.md";
const GMAIL = "doc:acme:default/gmail.md";
const MIRA = "agent:acme:default/mira";
const NOTES = "doc:acme:default/notes.md";

afterEach(() => {
  covered.groups = [];
  covered.waiting = [];
  vi.clearAllMocks();
});

describe("coverChipText", () => {
  it("names what it covers, +N for the rest, and who waits", () => {
    expect(coverChipText("Gmail", 0, null)).toBe("covering Gmail");
    expect(coverChipText("Gmail", 1, null)).toBe("covering Gmail +1");
    expect(coverChipText("Gmail", 0, "mira")).toBe("covering Gmail · mira needs you");
  });
});

describe("TileCoverChip", () => {
  it("draws nothing while the group covers nothing", () => {
    const { container } = render(<TileCoverChip scopeId={TEAM} cell={SPEC} />);
    expect(container.firstChild).toBeNull();
  });

  it("names the newest covered group, says who waits there, and uncovers it on a click", () => {
    covered.groups = [
      { cell: GMAIL, tabs: { keys: [GMAIL, MIRA], active: GMAIL } },
      { cell: NOTES, tabs: { keys: [NOTES], active: NOTES } },
    ];
    covered.waiting = [MIRA];
    render(<TileCoverChip scopeId={TEAM} cell={SPEC} />);
    const chip = screen.getByRole("button", { name: /^covering gmail\.md \+1 · mira needs you/ });
    expect(chip.className).toContain("text-needs-ink");
    fireEvent.click(chip);
    expect(covered.uncover).toHaveBeenCalledWith(TEAM, SPEC, GMAIL);
  });
});
