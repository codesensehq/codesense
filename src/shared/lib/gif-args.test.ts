// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { argObject, gifPickedArgs, gifSearchArgs, isGifProvider, optionalLimit } from "./gif-args";

describe("argObject", () => {
  it("takes an object, and absent args as an empty one", () => {
    expect(argObject({ a: 1 }, "v")).toEqual({ a: 1 });
    expect(argObject(undefined, "v")).toEqual({});
    expect(argObject(null, "v")).toEqual({});
  });
  it.each([[[1]], ["x"], [3]])("refuses %j", (value) => {
    expect(() => argObject(value, "v")).toThrow("v: args must be an object");
  });
});

describe("gifSearchArgs", () => {
  it("takes a query with a limit and provider", () => {
    expect(gifSearchArgs({ query: "cat", limit: 10.7, provider: "klipy" }, "v")).toEqual({
      query: "cat",
      ids: null,
      limit: 10,
      provider: "klipy",
      cursor: null,
    });
  });
  it("takes ids alone", () => {
    expect(gifSearchArgs({ ids: ["a", "b"] }, "v")).toEqual({
      query: null,
      ids: ["a", "b"],
      limit: null,
      provider: null,
      cursor: null,
    });
  });
  it("takes a page cursor with a query", () => {
    expect(gifSearchArgs({ query: "cat", cursor: 12 }, "v").cursor).toBe(12);
    expect(gifSearchArgs({ query: "cat", cursor: null }, "v").cursor).toBeNull();
  });
  it.each([
    [{ query: 3 }, "v: query, if present, must be a string"],
    [{ ids: [1] }, "v: ids, if present, must be an array of GIF ids"],
    [{}, "v: pass exactly one of {query} and {ids}"],
    [{ query: "a", ids: ["b"] }, "v: pass exactly one of {query} and {ids}"],
    [{ query: "a", limit: 0 }, "v: limit, if present, must be a positive number"],
    [{ query: "a", provider: "tenor" }, "v: provider, if present, must be 'giphy' or 'klipy'"],
    [{ query: "a", cursor: 0 }, "v: cursor, if present, must be a positive whole number"],
    [{ query: "a", cursor: 1.5 }, "v: cursor, if present, must be a positive whole number"],
    [{ query: "a", cursor: "2" }, "v: cursor, if present, must be a positive whole number"],
    [{ ids: ["a"], cursor: 2 }, "v: cursor pages a {query} search, not {ids}"],
  ])("refuses %j", (args, message) => {
    expect(() => gifSearchArgs(args, "v")).toThrow(message);
  });
});

describe("gifPickedArgs", () => {
  it("takes a provider and id", () => {
    expect(gifPickedArgs({ provider: "giphy", id: "x1" }, "v")).toEqual({
      provider: "giphy",
      id: "x1",
    });
  });
  it("refuses an unknown provider or a blank id", () => {
    expect(() => gifPickedArgs({ provider: "tenor", id: "x" }, "v")).toThrow(
      "v: {provider} must be 'giphy' or 'klipy'",
    );
    expect(() => gifPickedArgs({ provider: "giphy", id: "" }, "v")).toThrow(
      "v: {id} must be a GIF id from gifSearch",
    );
  });
});

describe("helpers", () => {
  it("isGifProvider and optionalLimit", () => {
    expect(isGifProvider("klipy")).toBe(true);
    expect(isGifProvider("tenor")).toBe(false);
    expect(optionalLimit(null, "v")).toBeUndefined();
    expect(() => optionalLimit(Number.NaN, "v")).toThrow();
  });
});
