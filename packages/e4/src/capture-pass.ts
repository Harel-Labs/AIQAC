import { byteCompare } from "@qarth/core";
import {
  deriveTransitions,
  instanceKeyOf,
  InstanceMirror,
  RelationalCounts,
  type BaselineCount,
  type BaselineRow,
  type DecodedTransaction,
  type Row,
  type Vocabulary,
} from "@qarth/capture";
import { z } from "zod";
import { groupsOf } from "#src/tags.ts";

/**
 * §08: the decoded stream through capture, compared with the database.
 *
 * Reported beside the zones, never inside them — a disagreement here is a
 * capture defect with a real input attached, not a fact about decoding. Counts
 * and mirror are seeded from the baselines taken at slot creation; afterwards
 * every derived child count is compared with a fresh `count(*)`, and every
 * mirror row with a fresh SELECT.
 */

const count = z.number().int().nonnegative();

export const capturePassSchema = z.strictObject({
  transactions: count,
  transitions: count,
  /** sort key: stream position. */
  errors: z.array(
    z.strictObject({
      xid: z.string(),
      groups: z.array(z.string()),
      error: z.string(),
      message: z.string(),
    }),
  ),
  /** sort key: childTable, childColumn, parentValue. */
  countMismatches: z.array(
    z.strictObject({
      childTable: z.string(),
      childColumn: z.string(),
      parentValue: z.string(),
      derived: z.number().int(),
      counted: count,
    }),
  ),
  /** sort key: table, then instanceKey. */
  mirrorMismatches: z.array(
    z.strictObject({
      table: z.string(),
      instanceKey: z.string(),
      kind: z.enum(["missing", "differs"]),
      /** sort key: byte-wise. */
      columns: z.array(z.string()),
    }),
  ),
  databaseRows: count,
  /** Mirror instances the database no longer has. */
  extraInstances: z.number().int(),
  /** Tables left out of the mirror for having no primary key. sort key: byte-wise. */
  unkeyedTables: z.array(z.string()),
});
export type CapturePass = z.infer<typeof capturePassSchema>;

export interface CapturePassInput {
  readonly vocabulary: Vocabulary;
  readonly baselineCounts: readonly BaselineCount[];
  readonly baselineRows: readonly BaselineRow[];
  readonly transactions: readonly DecodedTransaction[];
  readonly freshCounts: readonly BaselineCount[];
  readonly freshRows: readonly BaselineRow[];
}

function differingColumns(held: Row, fresh: Row): string[] {
  const columns = new Set([...Object.keys(held), ...Object.keys(fresh)]);
  return [...columns]
    .filter((c) => Object.hasOwn(held, c) !== Object.hasOwn(fresh, c) || held[c] !== fresh[c])
    .sort(byteCompare);
}

export function runCapturePass(input: CapturePassInput): CapturePass {
  const { vocabulary } = input;
  const keyed = (rows: readonly BaselineRow[]): BaselineRow[] =>
    rows.filter((r) => (vocabulary.primaryKeys.get(r.table)?.length ?? 0) > 0);
  const unkeyedTables = [
    ...new Set(
      [...input.baselineRows, ...input.freshRows]
        .map((r) => r.table)
        .filter((t) => !vocabulary.primaryKeys.get(t)?.length),
    ),
  ].sort(byteCompare);

  const counts = new RelationalCounts(input.baselineCounts);
  const mirror = new InstanceMirror(vocabulary, keyed(input.baselineRows));

  let transitions = 0;
  const errors: CapturePass["errors"] = [];
  for (const transaction of input.transactions) {
    try {
      transitions += deriveTransitions(transaction.changes, vocabulary, counts, mirror).length;
    } catch (error) {
      const groups = [...new Set(transaction.changes.flatMap((c) => groupsOf(c)))].sort(
        byteCompare,
      );
      errors.push({
        xid: transaction.xid,
        groups,
        error: error instanceof Error ? error.name : "unknown",
        message: error instanceof Error ? error.message.slice(0, 300) : String(error),
      });
    }
  }

  const countMismatches: CapturePass["countMismatches"] = [];
  const edges = new Map<string, { childTable: string; childColumn: string }>();
  for (const element of vocabulary.elements) {
    if (element.kind === "relational" && element.subkind === "fk_cardinality") {
      edges.set(`${element.childTable}.${element.childColumn}`, element);
    }
  }
  for (const { childTable, childColumn } of [...edges.values()]) {
    const on = (c: BaselineCount): boolean =>
      c.childTable === childTable && c.childColumn === childColumn;
    const parents = new Set(
      [...input.baselineCounts, ...input.freshCounts].filter(on).map((c) => c.parentValue),
    );
    for (const change of input.transactions.flatMap((t) => t.changes)) {
      if (change.table === childTable) {
        for (const value of [change.before?.[childColumn], change.after?.[childColumn]]) {
          if (value !== undefined && value !== null) {
            parents.add(value);
          }
        }
      }
    }
    for (const parentValue of parents) {
      const derived = counts.count(childTable, childColumn, parentValue);
      const counted =
        input.freshCounts.find((c) => on(c) && c.parentValue === parentValue)?.count ?? 0;
      if (derived !== counted) {
        countMismatches.push({ childTable, childColumn, parentValue, derived, counted });
      }
    }
  }
  countMismatches.sort(
    (a, b) =>
      byteCompare(a.childTable, b.childTable) ||
      byteCompare(a.childColumn, b.childColumn) ||
      byteCompare(a.parentValue, b.parentValue),
  );

  const mirrorMismatches: CapturePass["mirrorMismatches"] = [];
  const fresh = keyed(input.freshRows);
  let found = 0;
  for (const { table, row } of fresh) {
    const instanceKey = instanceKeyOf(row, table, vocabulary.primaryKeys.get(table) ?? []);
    if (!mirror.has(table, instanceKey)) {
      mirrorMismatches.push({ table, instanceKey, kind: "missing", columns: [] });
      continue;
    }
    found += 1;
    const columns = differingColumns(mirror.require(table, instanceKey), row);
    if (columns.length > 0) {
      mirrorMismatches.push({ table, instanceKey, kind: "differs", columns });
    }
  }
  mirrorMismatches.sort(
    (a, b) => byteCompare(a.table, b.table) || byteCompare(a.instanceKey, b.instanceKey),
  );

  return {
    transactions: input.transactions.length,
    transitions,
    errors,
    countMismatches,
    mirrorMismatches,
    databaseRows: fresh.length,
    extraInstances: mirror.size - found,
    unkeyedTables,
  };
}
