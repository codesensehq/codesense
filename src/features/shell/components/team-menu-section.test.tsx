// SPDX-License-Identifier: MIT
import { vi, describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ScratchItemsSwitch } from "./team-menu-section";
import { useScratchTeamUseStore } from "@/shared/stores/scratch-team-use-store";

const { mockGetScratchTeamUse, mockSetScratchTeamUse } = vi.hoisted(() => ({
  mockGetScratchTeamUse: vi.fn(),
  mockSetScratchTeamUse: vi.fn(),
}));
vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn(() => Promise.resolve()),
  loadAppState: vi.fn(() => Promise.resolve("{}")),
  // SLW-PT-20: the team's real "Use my private items" switch.
  getScratchTeamUse: mockGetScratchTeamUse,
  setScratchTeamUse: mockSetScratchTeamUse,
}));

// SLW-PT-20 AC-2: "Use my private items" — the team's switch, read from and written to the
// backend (the scratch repo), never browser storage.
describe("ScratchItemsSwitch", () => {
  beforeEach(() => {
    useScratchTeamUseStore.setState({ byTeam: {}, saving: {} });
    mockGetScratchTeamUse.mockReset();
    mockSetScratchTeamUse.mockReset();
    mockSetScratchTeamUse.mockResolvedValue(undefined);
  });

  it("reads the team's switch and turns it off through the backend", async () => {
    mockGetScratchTeamUse.mockResolvedValue(true);
    render(<ScratchItemsSwitch orgSlug="acme" team="platform" />);
    const row = screen.getByTestId("team-switcher-scratch-items");
    // Unlabelled (the Private tab), it names the team it covers.
    expect(row).toHaveTextContent("Use my private items in platform");
    expect(row.getAttribute("title")).toMatch(/^Covers platform's work/);
    const toggle = screen.getByRole("menuitemcheckbox");
    await vi.waitFor(() => expect(mockGetScratchTeamUse).toHaveBeenCalledWith("acme", "platform"));
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));

    await userEvent.click(toggle);
    expect(mockSetScratchTeamUse).toHaveBeenCalledWith("acme", "platform", false);
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(globalThis.localStorage?.getItem("codesense.personal-hide")).toBeNull();
  });

  it("with a label (the identity menu), names no team yet still sets that team's switch", async () => {
    mockGetScratchTeamUse.mockResolvedValue(false);
    render(<ScratchItemsSwitch orgSlug="acme" team="platform" label="Use my private items" />);
    const row = screen.getByTestId("team-switcher-scratch-items");
    expect(row).toHaveTextContent(/^Use my private items$/);
    expect(row.getAttribute("title")).toMatch(/^Covers this context repo's work/);
    expect(row.getAttribute("title")).not.toContain("platform");
    await vi.waitFor(() => expect(row).toHaveAttribute("aria-checked", "false"));
    await userEvent.click(row);
    expect(mockSetScratchTeamUse).toHaveBeenCalledWith("acme", "platform", true);
    await vi.waitFor(() => expect(row).toHaveAttribute("aria-checked", "true"));
  });

  it("outside a menu it is a switch with no lead spacer", async () => {
    mockGetScratchTeamUse.mockResolvedValue(true);
    render(<ScratchItemsSwitch orgSlug="acme" team="platform" inMenu={false} />);
    const toggle = screen.getByRole("switch");
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
    expect(toggle.firstElementChild).toHaveTextContent("Use my private items in platform");
  });

  it("shows OFF when the backend has it off, and a failed write snaps back", async () => {
    mockGetScratchTeamUse.mockResolvedValue(false);
    mockSetScratchTeamUse.mockRejectedValue(new Error("disk full"));
    render(<ScratchItemsSwitch orgSlug="acme" team="platform" />);
    const toggle = screen.getByRole("menuitemcheckbox");
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    await userEvent.click(toggle);
    await vi.waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "false"));
    expect(mockSetScratchTeamUse).toHaveBeenCalledWith("acme", "platform", true);
  });
});
