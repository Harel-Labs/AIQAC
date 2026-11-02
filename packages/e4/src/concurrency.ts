import { byteCompare } from "@qarth/core";
import type { DecodedTransaction } from "@qarth/capture";
import { z } from "zod";
import type { ConcurrencyReport } from "#src/known-writes.ts";
import type { TaggedIndex } from "#src/tags.ts";

/**
 * §05: P workers exhausting the pool, each running interactive transactions.
 *
 * Checked against what the probe knows and the database counts, never against
 * timing: every committed transaction in exactly one xid (no split), every xid
 * holding one transaction (no merge), each worker's rounds in the order it ran
 * them, and decoded inserts minus deletes equal to the change in `count(*)`.
 */

const count = z.number().int().nonnegative();

export const concurrencyResultSchema = z.strictObject({
  workers: count,
  rounds: count,
  committed: count,
  failed: count,
  /** Groups whose rows landed in more than one xid. sort key: byte-wise. */
  split: z.array(z.string()),
  /** Xids holding more than one group. sort key: byte-wise. */
  merged: z.array(z.string()),
  /** Committed groups with no decoded row. sort key: byte-wise. */
  lost: z.array(z.string()),
  /** Groups the probe reported failed that decoded anyway. sort key: byte-wise. */
  phantom: z.array(z.string()),
  /** A later round decoded before an earlier one of the same worker. sort key: worker, then round. */
  orderViolations: z.array(z.strictObject({ worker: count, round: count })),
  /** sort key: group. */
  rowMismatches: z.array(z.strictObject({ group: z.string(), written: count, decoded: count })),
  /** sort key: table. */
  totals: z.array(
    z.strictObject({ table: z.string(), decoded: z.number().int(), counted: z.number().int() }),
  ),
});
export type ConcurrencyResult = z.infer<typeof concurrencyResultSchema>;

export interface TableCount {
  readonly table: string;
  readonly count: number;
}

const CONCURRENT_GROUP = /^C\d+\.\d+$/;

export function evaluateConcurrency(
  report: ConcurrencyReport,
  transactions: readonly DecodedTransaction[],
  index: TaggedIndex,
  before: readonly TableCount[],
  after: readonly TableCount[],
): ConcurrencyResult {
  const committed = report.transactions.filter((t) => t.status === "committed");
  const failed = report.transactions.filter((t) => t.status === "failed");
  const xidsOf = (group: string): readonly string[] => index.xidsByGroup.get(group) ?? [];

  const orderViolations: { worker: number; round: number }[] = [];
  const byWorker = new Map<number, typeof committed>();
  for (const t of committed) {
    byWorker.set(t.worker, [...(byWorker.get(t.worker) ?? []), t]);
  }
  for (const [worker, rounds] of [...byWorker].sort(([a], [b]) => a - b)) {
    let last = -1;
    for (const t of [...rounds].sort((a, b) => a.round - b.round)) {
      const [xid] = xidsOf(t.group);
      const at = xid === undefined ? undefined : index.position.get(xid);
      if (at !== undefined) {
        if (at <= last) {
          orderViolations.push({ worker, round: t.round });
        }
        last = at;
      }
    }
  }

  const net = new Map<string, number>();
  for (const transaction of transactions) {
    for (const change of transaction.changes) {
      const delta = change.op === "insert" ? 1 : change.op === "delete" ? -1 : 0;
      net.set(change.table, (net.get(change.table) ?? 0) + delta);
    }
  }
  const countOf = (list: readonly TableCount[], table: string): number =>
    list.find((c) => c.table === table)?.count ?? 0;
  const tables = new Set([
    ...net.keys(),
    ...before.map((c) => c.table),
    ...after.map((c) => c.table),
  ]);
  const totals = [...tables]
    .sort(byteCompare)
    .map((table) => ({
      table,
      decoded: net.get(table) ?? 0,
      counted: countOf(after, table) - countOf(before, table),
    }))
    .filter((t) => t.decoded !== 0 || t.counted !== 0);

  return {
    workers: report.workers,
    rounds: report.rounds,
    committed: committed.length,
    failed: failed.length,
    split: committed
      .filter((t) => xidsOf(t.group).length > 1)
      .map((t) => t.group)
      .sort(byteCompare),
    merged: [...index.groupsByXid]
      .filter(([, groups]) => groups.filter((g) => CONCURRENT_GROUP.test(g)).length > 1)
      .map(([xid]) => xid)
      .sort(byteCompare),
    lost: committed
      .filter((t) => xidsOf(t.group).length === 0)
      .map((t) => t.group)
      .sort(byteCompare),
    phantom: failed
      .filter((t) => xidsOf(t.group).length > 0)
      .map((t) => t.group)
      .sort(byteCompare),
    orderViolations,
    rowMismatches: committed
      .map((t) => ({
        group: t.group,
        written: t.rows,
        decoded: index.rowsByGroup.get(t.group) ?? 0,
      }))
      .filter((m) => m.written !== m.decoded)
      .sort((a, b) => byteCompare(a.group, b.group)),
    totals,
  };
}
