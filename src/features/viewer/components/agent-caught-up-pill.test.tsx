// SPDX-License-Identifier: MIT
/**
 * The caught-up pill shows over an agent's CLI while its slot offers the first new line, and only
 * in the CLI view; a click scrolls there through the slot's offer. Its pane going takes it away.
 */
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useFirstNewLineReporter } from "../stores/held-output-store";
import { AgentCaughtUpPill } from "./agent-caught-up-pill";

const pill = () => screen.queryByRole("button", { name: "Show first new line" });

describe("the caught-up pill", () => {
  it("shows in the CLI view while the slot offers the first new line, and a click takes it", () => {
    const report = renderHook(() => useFirstNewLineReporter("sid-1", true));
    const view = render(<AgentCaughtUpPill sessionId="sid-1" shown />);
    expect(pill()).toBeNull();

    const show = vi.fn();
    act(() => report.result.current!(show));
    fireEvent.click(pill()!);
    expect(show).toHaveBeenCalledTimes(1);

    // Under the chat it waits; typing or scrolling in the terminal withdraws it.
    view.rerender(<AgentCaughtUpPill sessionId="sid-1" shown={false} />);
    expect(pill()).toBeNull();
    view.rerender(<AgentCaughtUpPill sessionId="sid-1" shown />);
    expect(pill()).not.toBeNull();
    act(() => report.result.current!(null));
    expect(pill()).toBeNull();
  });

  it("reads its own session's offer only, and goes with its pane", () => {
    const report = renderHook(() => useFirstNewLineReporter("sid-2", true));
    render(<AgentCaughtUpPill sessionId="sid-3" shown />);
    act(() => report.result.current!(vi.fn()));
    expect(pill()).toBeNull();

    render(<AgentCaughtUpPill sessionId="sid-2" shown />);
    expect(pill()).not.toBeNull();
    act(() => report.unmount());
    expect(pill()).toBeNull();
  });
});
