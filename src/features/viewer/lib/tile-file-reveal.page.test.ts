// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { parseReveal } from "./tile-file-reveal";

describe("parseReveal, for a PDF's page", () => {
  it("reads page=N, in any case, with room around it", () => {
    expect(parseReveal("page=3")).toEqual({ page: 3 });
    expect(parseReveal(" Page=12 ")).toEqual({ page: 12 });
  });

  it("never opens before the first page", () => {
    expect(parseReveal("page=0")).toEqual({ page: 1 });
  });

  it("keeps a line number a line and a heading a heading", () => {
    expect(parseReveal("42")).toEqual({ line: 42 });
    expect(parseReveal("L7")).toEqual({ line: 7 });
    expect(parseReveal("page three")).toEqual({ heading: "page three" });
    expect(parseReveal("page=")).toEqual({ heading: "page=" });
  });
});
