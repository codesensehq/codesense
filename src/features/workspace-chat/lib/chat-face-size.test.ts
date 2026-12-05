// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { chatFaceSize } from "./chat-face-size";

describe("chatFaceSize", () => {
  it.each([
    [0, 20],
    [250, 20],
    [359.9, 20],
    [360, 28],
    [500, 28],
    [640, 28],
    [640.1, 48],
    [900, 48],
  ])("a %ipx chat draws %ipx faces", (width, face) => {
    expect(chatFaceSize(width)).toBe(face);
  });
});
