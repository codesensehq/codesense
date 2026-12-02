// SPDX-License-Identifier: MIT
import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearMachinePick, pickMachine } from "@/shared/stores/machine-pick";

import { usePickedMachineRow } from "./use-picked-machine-row";

function Row({ id }: { id: string }) {
  const ref = useRef<HTMLLIElement>(null);
  const picked = usePickedMachineRow(id, ref);
  return <li ref={ref} data-testid={id} data-picked={picked ? "true" : undefined} />;
}

beforeEach(() => clearMachinePick());

describe("usePickedMachineRow", () => {
  it("marks the picked machine's row and scrolls it into view each time it is asked for", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(
      <ul>
        <Row id="m-1" />
        <Row id="m-7" />
      </ul>,
    );
    expect(screen.getByTestId("m-7").dataset.picked).toBeUndefined();
    act(() => pickMachine("m-7"));
    expect(screen.getByTestId("m-7").dataset.picked).toBe("true");
    expect(screen.getByTestId("m-1").dataset.picked).toBeUndefined();
    expect(scroll).toHaveBeenCalledTimes(1);
    act(() => pickMachine("m-7"));
    expect(scroll).toHaveBeenCalledTimes(2);
  });
});
