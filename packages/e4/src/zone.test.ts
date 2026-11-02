import { describe, expect, test } from "bun:test";
import type { ConcurrencyResult } from "#src/concurrency.ts";
import type { ImageCheck } from "#src/images.ts";
import { evaluateLag } from "#src/lag.ts";
import type { OperationResult } from "#src/operations.ts";
import { assignZone, worseZone, type ZoneInput } from "#src/zone.ts";

const op = (id: string, verdict: OperationResult["verdict"]): OperationResult => ({
  id,
  operation: id,
  status: "ran",
  expectedXids: 1,
  observedXids: verdict === "split" ? 2 : 1,
  expectedRows: 1,
  observedRows: 1,
  verdict,
  detail: "",
});

const IMAGES: ImageCheck = {
  checked: 3,
  complete: 3,
  unverifiable: 0,
  missingBefore: 0,
  mismatches: [],
};

const CONCURRENCY: ConcurrencyResult = {
  workers: 2,
  rounds: 1,
  committed: 2,
  failed: 0,
  split: [],
  merged: [],
  lost: [],
  phantom: [],
  orderViolations: [],
  rowMismatches: [],
  totals: [{ table: "Response", decoded: 2, counted: 2 }],
};

const sample = (rows: number, retainedBytes: number): ZoneInput["lag"]["consumed"] => ({
  rows,
  retainedBytes,
  walStatus: "reserved",
  safeWalSize: null,
});

const CLEAN: ZoneInput = {
  operations: [op("W1", "match"), op("W9a", "unsupported")],
  images: [IMAGES],
  concurrency: CONCURRENCY,
  lag: evaluateLag([sample(0, 100), sample(1000, 50_100)], sample(1000, 56)),
  sigintDropped: true,
  decodeErrors: 0,
};

describe("assignZone", () => {
  test("clean when every condition holds; an unsupported form is not a failure", () => {
    expect(assignZone(CLEAN)).toEqual({ zone: "clean", reasons: [] });
  });

  test("a unit of work in several xids is partial", () => {
    expect(assignZone({ ...CLEAN, operations: [op("W4", "split")] }).zone).toBe("partial");
    expect(
      assignZone({
        ...CLEAN,
        concurrency: { ...CONCURRENCY, orderViolations: [{ worker: 0, round: 1 }] },
      }).zone,
    ).toBe("partial");
  });

  test("merged, lost or a disagreeing prior row is unreliable, and wins over partial", () => {
    expect(
      assignZone({
        ...CLEAN,
        operations: [op("W4", "split")],
        concurrency: { ...CONCURRENCY, merged: ["9"] },
      }).zone,
    ).toBe("unreliable");
    expect(assignZone({ ...CLEAN, images: [{ ...IMAGES, missingBefore: 1 }] }).zone).toBe(
      "unreliable",
    );
    expect(
      assignZone({
        ...CLEAN,
        concurrency: { ...CONCURRENCY, totals: [{ table: "Response", decoded: 3, counted: 2 }] },
      }).zone,
    ).toBe("unreliable");
  });

  test("a condition of clean that §10 zones nowhere assigns no zone, with its reason", () => {
    const stuck = assignZone({
      ...CLEAN,
      lag: evaluateLag([sample(0, 100), sample(1000, 50_100)], sample(1000, 50_100)),
    });
    expect(stuck.zone).toBeNull();
    expect(stuck.reasons[0]).toContain("retention did not fall");
    expect(assignZone({ ...CLEAN, sigintDropped: false }).zone).toBeNull();
    expect(assignZone({ ...CLEAN, operations: [op("W2", "not-run")] }).zone).toBeNull();
    expect(assignZone({ ...CLEAN, decodeErrors: 1 }).zone).toBeNull();
  });

  test("unreliable still wins over an unassignable condition", () => {
    expect(
      assignZone({ ...CLEAN, sigintDropped: false, operations: [op("W12", "lost")] }).zone,
    ).toBe("unreliable");
  });
});

describe("worseZone and evaluateLag", () => {
  test("the verdict is the harder target's, and absent while either has none", () => {
    expect(worseZone("clean", "partial")).toBe("partial");
    expect(worseZone("unreliable", "partial")).toBe("unreliable");
    expect(worseZone("clean", null)).toBeNull();
  });

  test("retention is a slope across samples, and falls only below the last sample", () => {
    const lag = evaluateLag(
      [sample(2000, 300_000), sample(0, 100_000), sample(1000, 200_000)],
      sample(2000, 1_000),
    );
    expect(lag.samples.map((s) => s.rows)).toEqual([0, 1000, 2000]);
    expect(lag.bytesPer1kWrites).toBe(100_000);
    expect(lag.fell).toBe(true);
  });
});
