import { describe, expect, it } from "vitest";
import { toTsQuery } from "./service";

describe("toTsQuery", () => {
  it("folds diacritics and builds a prefix AND query", () => {
    expect(toTsQuery("Bát phở  Đà Lạt")).toBe("bat:* & pho:* & da:* & lat:*");
  });
  it("drops tsquery syntax so user input cannot break the query", () => {
    expect(toTsQuery("pho & !(bo) | 'x':*")).toBe("pho:* & bo:* & x:*");
    expect(toTsQuery("&&& !!")).toBeNull();
  });
});
