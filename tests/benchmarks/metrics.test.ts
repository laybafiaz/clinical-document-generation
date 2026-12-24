import { expect, it } from "vitest";
import { rate, combine, normalize } from "@/server/benchmarks/types";
it("does not turn no-data into zero", () => {
  expect(rate(0, 0)).toBeNull();
  expect(rate(null, 2)).toBeNull();
  expect(rate(2, 3)).toBeCloseTo(2 / 3);
  expect(
    combine([
      { numerator: 1, denominator: 2 },
      { numerator: 9, denominator: 10 },
    ]),
  ).toBeCloseTo(10 / 12);
});
it("rejects invalid denominators and unsafe precision", () => {
  for (const n of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => rate(1, n)).toThrow();
  expect(() => normalize({ n: { value: "9007199254740993" } })).toThrow();
  expect(() =>
    combine([
      { numerator: Number.MAX_SAFE_INTEGER, denominator: 1 },
      { numerator: 1, denominator: 1 },
    ]),
  ).toThrow();
});
it("normalizes dates and scalar wrappers without changing nulls", () => {
  expect(normalize({ n: { value: "3" }, started_at: { value: "2026-10-08T01:00:00Z" }, anls: null })).toEqual({
    n: 3,
    started_at: "2026-10-08T01:00:00Z",
    anls: null,
  });
});
it("rejects malformed count denominators without inventing rates", () => {
  for (const denominator of [-1, 0.5, Infinity])
    expect(() => normalize({ answer_pass_denominator: denominator })).toThrow();
});
