import { describe, expect, test } from "bun:test";
import { insert, remove, tx } from "#src/fixtures.test-support.ts";
import { KNOWN_WRITES, knownWritesFor, type OperationReport } from "#src/known-writes.ts";
import { countUntagged, evaluateOperations, unexpectedGroups, verdictOf } from "#src/operations.ts";
import { indexByTag, tag } from "#src/tags.ts";

const ran = (id: string, rows: number, calls = 1): OperationReport => ({
  id,
  status: "ran",
  calls,
  rows,
  detail: "",
});

describe("verdictOf", () => {
  test("names the failure, not just that there was one", () => {
    expect(verdictOf(1, 1, 3, 3)).toBe("match");
    expect(verdictOf(1, 2, 3, 3)).toBe("split");
    expect(verdictOf(3, 2, 3, 3)).toBe("merged");
    expect(verdictOf(1, 0, 1, 0)).toBe("lost");
    expect(verdictOf(0, 1, 0, 1)).toBe("decoded-aborted");
    expect(verdictOf(0, 0, 0, 0)).toBe("match");
    expect(verdictOf(1, 1, 4, 3)).toBe("rows-mismatch");
  });
});

describe("evaluateOperations", () => {
  const transactions = [
    tx("100", insert("Recipient", { id: "1", name: tag("W1", 0) })),
    tx("101", insert("Envelope", { id: "e", title: tag("W4", 0) })),
    tx(
      "102",
      insert("Recipient", { id: "2", name: tag("W4", 1) }),
      insert("Recipient", { id: "3", name: tag("W4", 2) }),
    ),
    tx("103", insert("Recipient", { id: "4", name: tag("W7", 0) })),
    tx("104", insert("Recipient", { id: "5", name: tag("W7", 1) })),
    tx("105", insert("Recipient", { id: "6", name: tag("W10", 0) })),
    tx(
      "106",
      insert("Recipient", { id: "7", name: tag("W8", 0) }),
      insert("Recipient", { id: "8", name: tag("W8", 1) }),
    ),
    tx("107", remove("Recipient", { id: "9", name: "untagged fixture" })),
  ];
  const index = indexByTag(transactions);
  const reports: OperationReport[] = [
    ran("W1", 1),
    ran("W4", 3),
    ran("W7", 3, 3),
    { id: "W10", status: "threw-as-expected", calls: 1, rows: 1, detail: "" },
    ran("W8", 3),
    { id: "W9a", status: "unsupported", calls: 0, rows: 0, detail: "no $kysely" },
    { id: "W3", status: "failed", calls: 0, rows: 0, detail: "boom" },
    ran("W12", 1),
  ];
  const results = new Map(
    evaluateOperations(knownWritesFor("documenso"), reports, index).map((r) => [r.id, r]),
  );

  test("a match, a split unit of work, and calls merged into fewer xids", () => {
    expect(results.get("W1")?.verdict).toBe("match");
    expect(results.get("W4")).toMatchObject({ expectedXids: 1, observedXids: 2, verdict: "split" });
    expect(results.get("W7")).toMatchObject({
      expectedXids: 3,
      observedXids: 2,
      verdict: "merged",
    });
  });

  test("an aborted transaction that decoded, rows short, and a write that vanished", () => {
    expect(results.get("W10")).toMatchObject({
      expectedXids: 0,
      expectedRows: 0,
      verdict: "decoded-aborted",
    });
    expect(results.get("W8")).toMatchObject({
      expectedRows: 3,
      observedRows: 2,
      verdict: "rows-mismatch",
    });
    expect(results.get("W12")?.verdict).toBe("lost");
  });

  test("unsupported is recorded, never substituted; a failure or a silence is not-run", () => {
    expect(results.get("W9a")).toMatchObject({
      verdict: "unsupported",
      expectedXids: null,
      detail: "no $kysely",
    });
    expect(results.get("W3")?.verdict).toBe("not-run");
    expect(results.get("W2")).toMatchObject({
      verdict: "not-run",
      detail: "not reported by the probe",
    });
  });

  test("W10 that did not throw has not measured anything", () => {
    const [w10] = evaluateOperations(
      KNOWN_WRITES.filter((w) => w.id === "W10"),
      [ran("W10", 1)],
      index,
    );
    expect(w10?.verdict).toBe("not-run");
  });

  test("W9 applies to documenso only, and the catalogue keeps its order", () => {
    expect(knownWritesFor("formbricks").map((w) => w.id)).not.toContain("W9a");
    expect([...results.keys()].slice(0, 3)).toEqual(["W1", "W2", "W3"]);
  });

  test("untagged changes and unclaimed groups are counted, not dropped", () => {
    expect(countUntagged(index)).toEqual([{ table: "Recipient", op: "delete", count: 1 }]);
    expect(unexpectedGroups(index, (g) => g !== "W8")).toEqual(["W8"]);
  });

  test("a change carrying two groups belongs to neither", () => {
    const both = indexByTag([tx("1", insert("Recipient", { a: tag("W1", 0), b: tag("W2", 0) }))]);
    expect(both.ambiguous).toHaveLength(1);
    expect(both.xidsByGroup.size).toBe(0);
  });
});
