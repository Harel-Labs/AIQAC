/**
 * The in-memory arm's evidence for one pass (E3 round 04): read the store shim's
 * log and give it the shape the WAL arm's evidence has, so the same verdict code
 * judges both.
 *
 * The shim records, per test span: which tables changed in the store
 * (`write`), each time the mutation altered what would have been stored
 * (`fired`), nested writes to the mutated model it could not act on
 * (`notInterceptable`), spellings of an edge it does not handle (`unhandled`),
 * a mutation the store has no model or field for (`unresolved`), and which test
 * file each store was built in (`store`).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

interface StoreRecord {
  readonly kind: "write" | "fired" | "notInterceptable" | "unhandled" | "unresolved" | "store";
  readonly testId: string | null;
  readonly span: string | null;
  readonly table?: string;
  readonly rows?: number;
  readonly mutation?: string;
  readonly reason?: string;
  readonly collected?: string | null;
}

export interface StoreEvidence {
  readonly writesByTest: {
    testId: string;
    tables: string[];
    bodyRows: number;
    fixtureRows: number;
  }[];
  readonly fired: { mutation: string; testId: string | null; span: string | null }[];
  readonly store: {
    /** Test files that built the in-memory store — the only files a mutation in it can affect. */
    readonly files: string[];
    readonly notInterceptable: { mutation: string; table: string; testId: string | null }[];
    readonly unhandled: { mutation: string; reason: string; testId: string | null }[];
    readonly unresolved: string[];
  };
}

export function readStoreEvidence(path: string): StoreEvidence {
  const records: StoreRecord[] = existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line): StoreRecord => JSON.parse(line))
    : [];

  const perTest = new Map<string, { tables: Set<string>; bodyRows: number; fixtureRows: number }>();
  for (const r of records) {
    if (r.kind !== "write" || r.testId === null || r.table === undefined) {
      continue;
    }
    const acc = perTest.get(r.testId) ?? { tables: new Set<string>(), bodyRows: 0, fixtureRows: 0 };
    // Body writes only name tables (R7); setup and teardown rows are fixture —
    // in this arm that includes the store's own reset before each test.
    if (r.span === "body") {
      acc.tables.add(r.table);
      acc.bodyRows += r.rows ?? 1;
    } else {
      acc.fixtureRows += r.rows ?? 1;
    }
    perTest.set(r.testId, acc);
  }

  return {
    writesByTest: [...perTest]
      .filter(([, acc]) => acc.bodyRows > 0 || acc.fixtureRows > 0)
      .map(([testId, acc]) => ({
        testId,
        tables: [...acc.tables].sort(),
        bodyRows: acc.bodyRows,
        fixtureRows: acc.fixtureRows,
      })),
    fired: records
      .filter((r) => r.kind === "fired" && r.mutation !== undefined)
      .map((r) => ({ mutation: r.mutation ?? "", testId: r.testId, span: r.span })),
    store: {
      files: [...new Set(records.filter((r) => r.kind === "store").map((r) => r.collected ?? null))]
        .filter((f): f is string => f !== null)
        .sort(),
      notInterceptable: records
        .filter((r) => r.kind === "notInterceptable")
        .map((r) => ({ mutation: r.mutation ?? "", table: r.table ?? "", testId: r.testId })),
      unhandled: records
        .filter((r) => r.kind === "unhandled")
        .map((r) => ({ mutation: r.mutation ?? "", reason: r.reason ?? "", testId: r.testId })),
      unresolved: [
        ...new Set(records.filter((r) => r.kind === "unresolved").map((r) => r.mutation ?? "")),
      ],
    },
  };
}

/**
 * The tests a store-arm mutation pass runs: every test clean-1 recorded in a
 * file that built the store. Judging against the whole clean suite instead
 * would count each unrun test as failed and call every mutation killed.
 */
export function storeScope(outDir: string): Set<string> {
  const files = new Set(readStoreEvidence(join(outDir, "clean-1.store.jsonl")).store.files);
  return new Set(
    readFileSync(join(outDir, "clean-1.outcomes.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line): { testId: string; file: string } => JSON.parse(line))
      .filter((o) => files.has(o.file))
      .map((o) => o.testId),
  );
}
