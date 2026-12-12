// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyPresentSnapshot } from "@/features/presence/lib/presence-control";
import { usePresenceStore } from "@/features/presence/lib/presence-store";
import { render, screen } from "@/test-utils";
import type { AgentSessionRow } from "@/tauri/commands";

import { PopupFacts } from "./agents-popup-facts";

const row = (fields: Partial<AgentSessionRow> = {}) =>
  ({ handle: "_worker/acme/core/kit", sessionId: "s-kit", ...fields }) as AgentSessionRow;

describe("the agent popover's facts line", () => {
  afterEach(() => {
    applyPresentSnapshot({ byRole: {} } as never);
    usePresenceStore.setState({ bySession: {} });
    vi.useRealTimers();
  });

  it("names the story, the workspace and how long since the agent last did anything", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    render(
      <PopupFacts
        row={row({ story: "FIN-12", activityAtMs: 1_000_000 - 120_000 })}
        workspace="Q2 review"
      />,
    );
    const facts = screen.getByTestId("agent-popup-facts");
    expect(facts).toHaveTextContent("Story FIN-12");
    expect(facts).toHaveTextContent("Workspace Q2 review");
    expect(facts).toHaveTextContent("Last active 2m ago");
    expect(screen.queryByTestId("agent-popup-using")).toBeNull();
  });

  it("says the app it is using only while the person lets it use their apps and it works", () => {
    usePresenceStore.setState({ bySession: { "s-kit": { app: "sheets" } } } as never);
    const working = row({ effectiveStatus: "running" });
    const { rerender } = render(<PopupFacts row={working} workspace="Q2 review" />);
    expect(screen.queryByTestId("agent-popup-using")).toBeNull();
    applyPresentSnapshot({
      byRole: { "_worker/acme/core/kit": { present: true, hidden: false } },
    } as never);
    rerender(<PopupFacts row={working} workspace="Q2 review" />);
    expect(screen.getByTestId("agent-popup-using")).toHaveTextContent(/^using /);
    // Done, or waiting on the person, it uses nothing: the last app it acted in is not news.
    rerender(<PopupFacts row={row({ effectiveStatus: "idle" })} workspace="Q2 review" />);
    expect(screen.queryByTestId("agent-popup-using")).toBeNull();
  });

  it("leaves out what the agent has none of, and draws no line with nothing to say", () => {
    const { container } = render(<PopupFacts row={row()} workspace={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
