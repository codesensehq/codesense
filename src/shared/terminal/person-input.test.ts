// SPDX-License-Identifier: MIT
// A person's input to a terminal display, told apart from the reports the terminal sends itself.
import { describe, expect, it, vi } from "vitest";

import { isTerminalReport, notePersonInput, onPersonInput } from "./person-input";

describe("isTerminalReport", () => {
  it.each([
    ["focus in", "\x1b[I"],
    ["focus out", "\x1b[O"],
    ["a cursor position", "\x1b[12;40R"],
    ["device attributes", "\x1b[?1;2c"],
    ["a mode reply", "\x1b[?2026;2$y"],
    ["an OSC reply ended by BEL", "\x1b]11;rgb:0000/0000/0000\x07"],
    ["an OSC reply ended by ST", "\x1b]10;rgb:ffff/ffff/ffff\x1b\\"],
    ["a DCS reply", "\x1bP1$r0m\x1b\\"],
    ["several reports", "\x1b[I\x1b[12;40R"],
  ])("is a report: %s", (_name, data) => {
    expect(isTerminalReport(data)).toBe(true);
  });

  it.each([
    ["a key", "1"],
    ["Enter", "\r"],
    ["Escape", "\x1b"],
    ["an arrow key", "\x1b[A"],
    ["a report then a key", "\x1b[Iy"],
    ["a paste", "\x1b[200~ls\x1b[201~"],
    ["an unended OSC", "\x1b]11;rgb"],
  ])("is input: %s", (_name, data) => {
    expect(isTerminalReport(data)).toBe(false);
  });
});

describe("notePersonInput", () => {
  it("tells each listener the session a person typed into, and never a report", () => {
    const heard = vi.fn();
    const stop = onPersonInput(heard);
    notePersonInput("sid-1", "\x1b[O");
    expect(heard).not.toHaveBeenCalled();
    notePersonInput("sid-1", "y");
    expect(heard).toHaveBeenCalledWith("sid-1");
    stop();
    notePersonInput("sid-1", "y");
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
