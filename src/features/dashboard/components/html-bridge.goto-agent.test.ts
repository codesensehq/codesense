// SPDX-License-Identifier: MIT
/** Go to ‹sender› (`gotoAgent`): a sender with a story opens in its story workspace with tiles on. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const step = vi.hoisted(() => ({ goTo: vi.fn() }));
const locate = vi.hoisted(() => vi.fn(async () => ({ located: true, outcome: { shown: "tab" } })));
vi.mock("@/features/viewer/lib/story-workspace-app", () => ({
  goToSenderInStoryWorkspace: step.goTo,
}));
vi.mock("@/features/weft/lib/locate-agent", () => ({ locateAgentByAgentId: locate }));

import { HTML_BRIDGE_ALLOWLIST } from "./html-bridge";

const SENDER = "_worker/acme/delivery/story-431";

beforeEach(() => vi.clearAllMocks());

describe("gotoAgent", () => {
  it("opens the sender's story workspace when the story step takes it", async () => {
    step.goTo.mockResolvedValue(true);
    await expect(HTML_BRIDGE_ALLOWLIST.gotoAgent({ agentId: SENDER })).resolves.toEqual({
      located: true,
      outcome: { shown: "tab" },
    });
    expect(step.goTo).toHaveBeenCalledWith(SENDER);
    expect(locate).not.toHaveBeenCalled();
  });

  it("keeps today's target for a sender with no story, or with tiles off", async () => {
    step.goTo.mockResolvedValue(false);
    await HTML_BRIDGE_ALLOWLIST.gotoAgent({ agentId: "foreman", preserveFocus: true });
    expect(locate).toHaveBeenCalledWith("foreman", { preserveFocus: true, inWorkspace: true });
  });
});
