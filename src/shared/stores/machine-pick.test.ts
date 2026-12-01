// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { clearMachinePick, pickMachine, useMachinePick } from "./machine-pick";

beforeEach(() => clearMachinePick());

describe("the Machines row to pick", () => {
  it("holds the machine a surface asked Machines to pick, until it is cleared", () => {
    expect(useMachinePick.getState().machineId).toBeNull();
    pickMachine("m-7");
    expect(useMachinePick.getState().machineId).toBe("m-7");
    clearMachinePick();
    expect(useMachinePick.getState().machineId).toBeNull();
  });

  it("counts each ask, so asking again for the same machine picks it again", () => {
    pickMachine("m-7");
    const first = useMachinePick.getState().seq;
    pickMachine("m-7");
    expect(useMachinePick.getState().seq).toBe(first + 1);
  });
});
