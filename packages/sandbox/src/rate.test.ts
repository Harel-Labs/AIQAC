import { describe, expect, test } from "bun:test";
import { bootRate } from "#src/rate.ts";

describe("bootRate", () => {
  test("infrastructure-lost runs leave the denominator and are listed beside it", () => {
    const rate = bootRate([
      { target: "a", outcome: "ready" },
      { target: "b", outcome: "up-failed" },
      { target: "c", outcome: "infrastructure-lost" },
      { target: "d", outcome: "infrastructure-lost" },
    ]);
    expect(rate.ready).toBe(1);
    expect(rate.counted).toBe(2);
    expect(rate.rate).toBe(0.5);
    expect(rate.infrastructureLost).toEqual(["c", "d"]);
  });

  test("a sweep that was all outage has no rate, not a zero", () => {
    const rate = bootRate([{ target: "a", outcome: "infrastructure-lost" }]);
    expect(rate.counted).toBe(0);
    expect(rate.rate).toBeNull();
    expect(rate.infrastructureLost).toEqual(["a"]);
  });

  test("the listing is sorted by target so the artifact is byte-stable", () => {
    const rate = bootRate([
      { target: "z", outcome: "infrastructure-lost" },
      { target: "m", outcome: "infrastructure-lost" },
    ]);
    expect(rate.infrastructureLost).toEqual(["m", "z"]);
  });
});
