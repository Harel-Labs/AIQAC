import type { DecodedTransaction, Row } from "@qarth/capture";
import { z } from "zod";

/**
 * Does every prior row arrive whole? (§09, "before-image complete")
 *
 * The decoder fills a NULL the plugin skipped, so "every column is present" is
 * true by construction and proves nothing. The check is against an independent
 * source instead: each UPDATE and DELETE's prior row must equal the row as last
 * known — from the baseline SELECT taken before the phase, or from the stream's
 * own earlier after-image of that row. A column dropped by decoding arrives as
 * a filled NULL and disagrees with a value that was really there.
 */

const count = z.number().int().nonnegative();
const MAX_SHOWN = 120;

export const imageCheckSchema = z.strictObject({
  checked: count,
  complete: count,
  /** Rows the phase's baseline did not hold and the stream had not yet written. */
  unverifiable: count,
  /** UPDATE or DELETE with no prior row at all. */
  missingBefore: count,
  /** sort key: stream position. */
  mismatches: z.array(
    z.strictObject({
      xid: z.string(),
      table: z.string(),
      op: z.enum(["update", "delete"]),
      instance: z.string(),
      /** Known columns the prior row did not carry. */
      missing: z.array(z.string()),
      /** sort key: column. Values truncated for display. */
      differing: z.array(
        z.strictObject({
          column: z.string(),
          decoded: z.string().nullable(),
          known: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type ImageCheck = z.infer<typeof imageCheckSchema>;

function keyOf(table: string, row: Row, primaryKey: readonly string[]): string | null {
  const values: (string | null)[] = [];
  for (const column of primaryKey) {
    if (!Object.hasOwn(row, column)) {
      return null;
    }
    values.push(row[column] ?? null);
  }
  return JSON.stringify([table, values]);
}

function shown(value: string | null | undefined): string | null {
  return value === undefined || value === null ? null : value.slice(0, MAX_SHOWN);
}

export function checkPriorImages(
  transactions: readonly DecodedTransaction[],
  baseline: readonly { readonly table: string; readonly row: Row }[],
  primaryKeys: ReadonlyMap<string, readonly string[]>,
): ImageCheck {
  const known = new Map<string, Row>();
  const pk = (table: string): readonly string[] => primaryKeys.get(table) ?? [];
  for (const { table, row } of baseline) {
    const key = pk(table).length === 0 ? null : keyOf(table, row, pk(table));
    if (key !== null) {
      known.set(key, row);
    }
  }

  const result: ImageCheck = {
    checked: 0,
    complete: 0,
    unverifiable: 0,
    missingBefore: 0,
    mismatches: [],
  };
  for (const transaction of transactions) {
    for (const change of transaction.changes) {
      const columns = pk(change.table);
      if (change.op !== "insert") {
        if (change.before === null) {
          result.missingBefore += 1;
        } else {
          const key = columns.length === 0 ? null : keyOf(change.table, change.before, columns);
          const prior = key === null ? undefined : known.get(key);
          if (key === null || prior === undefined) {
            result.unverifiable += 1;
          } else {
            result.checked += 1;
            const before = change.before;
            const missing = Object.keys(prior)
              .filter((c) => !Object.hasOwn(before, c))
              .sort();
            const differing = Object.keys(prior)
              .filter((c) => Object.hasOwn(before, c) && before[c] !== prior[c])
              .sort()
              .map((column) => ({
                column,
                decoded: shown(before[column]),
                known: shown(prior[column]),
              }));
            if (missing.length === 0 && differing.length === 0) {
              result.complete += 1;
            } else {
              result.mismatches.push({
                xid: transaction.xid,
                table: change.table,
                op: change.op,
                instance: key,
                missing,
                differing,
              });
            }
            known.delete(key);
          }
        }
      }
      if (change.after !== null && columns.length > 0) {
        const key = keyOf(change.table, change.after, columns);
        if (key !== null) {
          known.set(key, change.after);
        }
      }
    }
  }
  return result;
}
