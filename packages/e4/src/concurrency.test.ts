import { describe, expect, test } from "bun:test";
import { evaluateConcurrency } from "#src/concurrency.ts";
import { insert, tx } from "#src/fixtures.test-support.ts";
import type { ConcurrencyReport } from "#src/known-writes.ts";
import { indexByTag, tag } from "#src/tags.ts";

type Transaction = ConcurrencyReport["transactions"][number];

const committed = (worker: number, round: number, rows = 1): Transaction => ({
  worker,
  round,
  group: `C${String(worker)}.${String(round)}`,
  status: "committed",
  rows,
  detail: "",
});

const row = (group: string, n = 0): ReturnType<typeof insert> =>
  insert("Response", { id: `${group}-${String(n)}`, s: tag(group, n) });

describe("evaluateConcurrency", () => {
  test("interleaved but whole, in each worker's order, with totals that agree: nothing to report", () => {
    const transactions = [
      tx("1", row("C0.0")),
      tx("2", row("C1.0")),
      tx("3", row("C0.1")),
      tx("4", row("C1.1")),
    ];
    const report: ConcurrencyReport = {
      workers: 2,
      rounds: 2,
      transactions: [committed(0, 0), committed(0, 1), committed(1, 0), committed(1, 1)],
    };
    const result = evaluateConcurrency(
      report,
      transactions,
      indexByTag(transactions),
      [{ table: "Response", count: 5 }],
      [{ table: "Response", count: 9 }],
    );
    expect(result).toMatchObject({
      committed: 4,
      split: [],
      merged: [],
      lost: [],
      phantom: [],
      orderViolations: [],
      rowMismatches: [],
      totals: [{ table: "Response", decoded: 4, counted: 4 }],
    });
  });

  test("split, merged, lost, phantom, out of order, and short — each found by what the probe knows", () => {
    const transactions = [
      tx("1", row("C0.1")),
      tx("2", row("C0.0")),
      tx("3", row("C1.0", 0)),
      tx("4", row("C1.0", 1)),
      tx("5", row("C2.0"), row("C3.0")),
    ];
    const report: ConcurrencyReport = {
      workers: 5,
      rounds: 2,
      transactions: [
        committed(0, 0),
        committed(0, 1),
        committed(1, 0, 2),
        committed(2, 0),
        committed(3, 0, 2),
        committed(4, 0),
        { ...committed(4, 1), status: "failed" },
      ],
    };
    const result = evaluateConcurrency(
      report,
      transactions,
      indexByTag(transactions),
      [],
      [{ table: "Response", count: 5 }],
    );
    expect(result.split).toEqual(["C1.0"]);
    expect(result.merged).toEqual(["5"]);
    expect(result.lost).toEqual(["C4.0"]);
    expect(result.phantom).toEqual([]);
    expect(result.orderViolations).toEqual([{ worker: 0, round: 1 }]);
    expect(result.rowMismatches).toEqual([
      { group: "C3.0", written: 2, decoded: 1 },
      { group: "C4.0", written: 1, decoded: 0 },
    ]);
    expect(result.totals).toEqual([{ table: "Response", decoded: 6, counted: 5 }]);
  });

  test("a transaction the probe saw fail must not decode", () => {
    const transactions = [tx("1", row("C0.0"))];
    const report: ConcurrencyReport = {
      workers: 1,
      rounds: 1,
      transactions: [{ ...committed(0, 0), status: "failed" }],
    };
    expect(
      evaluateConcurrency(report, transactions, indexByTag(transactions), [], []).phantom,
    ).toEqual(["C0.0"]);
  });
});
