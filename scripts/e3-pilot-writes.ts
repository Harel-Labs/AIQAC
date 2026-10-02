/**
 * R4's unexpressible list, for one pass: decoded writes no alphabet element
 * describes, with how many tests produced each.
 *
 * Split from the pass module because it needs the vocabulary, and the pass
 * module needs nothing but the database. It was once a hardcoded zero in the
 * report — true for a suite that wrote nothing, and a false claim the moment a
 * target's tests wrote 403 rows.
 *
 * What counts as a column write: every non-null column of an inserted row, and
 * every column whose value an update changed. A delete removes a row rather
 * than writing a column, and is left to the relational elements.
 */
import {
  unexpressibleWrites,
  type AttributedStream,
  type CaptureElement,
  type Vocabulary,
} from "@qarth/capture";
import { byteCompare } from "@qarth/core";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface UnexpressibleEntry {
  readonly table: string;
  readonly column: string;
  readonly verb: "insert" | "update" | "delete";
  /** Tests whose body span produced this write. sort key: none — a count. */
  readonly tests: number;
}

/** A row's identity is not its state, so its key columns are never unexpressible. */
export const PRIMARY_KEYS_SQL = `
SELECT coalesce(json_object_agg(t, cols), '{}') FROM (
  SELECT c.relname AS t, array_agg(a.attname ORDER BY a.attnum) AS cols
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
  WHERE i.indisprimary AND n.nspname = 'public'
  GROUP BY c.relname
) s`;

export function parsePrimaryKeys(raw: string): Map<string, readonly string[]> {
  const parsed: Record<string, string[]> = JSON.parse(raw);
  return new Map(Object.entries(parsed));
}

export function loadVocabulary(
  root: string,
  target: string,
  primaryKeys: ReadonlyMap<string, readonly string[]>,
): Vocabulary {
  const body = JSON.parse(
    readFileSync(join(root, `experimental/runs/${target}/alphabet.json`), "utf8"),
  ).body;
  const elements: CaptureElement[] = [...body.columnar, ...body.relational, ...body.invariant];
  return { elements, primaryKeys };
}

/** sort key: table, then column, then verb, byte-wise. */
export function unexpressibleOf(
  stream: AttributedStream,
  vocabulary: Vocabulary,
): UnexpressibleEntry[] {
  const testsByWrite = new Map<string, Set<string>>();
  const writes: { table: string; column: string; verb: "insert" | "update" | "delete" }[] = [];

  for (const entry of stream.attributed) {
    if (entry.span !== "body") {
      continue;
    }
    for (const change of entry.transaction.changes) {
      const columns =
        change.op === "insert"
          ? Object.entries(change.after ?? {})
              .filter(([, value]) => value !== null)
              .map(([column]) => column)
          : change.op === "update"
            ? Object.keys(change.after ?? {}).filter(
                (column) => change.before?.[column] !== change.after?.[column],
              )
            : [];
      for (const column of columns) {
        const key = `${change.table} ${column} ${change.op}`;
        const tests = testsByWrite.get(key) ?? new Set<string>();
        tests.add(entry.attribution.testId);
        testsByWrite.set(key, tests);
        writes.push({ table: change.table, column, verb: change.op });
      }
    }
  }

  return unexpressibleWrites(writes, vocabulary)
    .map((write) => ({
      table: write.table,
      column: write.column,
      verb: write.verb,
      tests: testsByWrite.get(`${write.table} ${write.column} ${write.verb}`)?.size ?? 0,
    }))
    .sort(
      (a, b) =>
        byteCompare(a.table, b.table) ||
        byteCompare(a.column, b.column) ||
        byteCompare(a.verb, b.verb),
    );
}
