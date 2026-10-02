import { z } from "zod";
import type { ConcurrencyResult } from "#src/concurrency.ts";
import type { ImageCheck } from "#src/images.ts";
import type { LagResult } from "#src/lag.ts";
import type { OperationResult } from "#src/operations.ts";

/**
 * §10's zones, as a function fixed before any run.
 *
 * `unreliable` wins over everything: any one of its conditions invalidates
 * §03 regardless of what else held. `partial` is a unit of work spread across
 * xids, or a concurrency boundary defect — a round decoded out of its worker's
 * order is one.
 *
 * One gap in the protocol, resolved here before data rather than after: §10
 * makes "retention falls once consumed" and "the slot is dropped on SIGINT"
 * conditions of `clean`, and assigns their failure to no other zone. Neither
 * says anything about decoding — one is the server, the other is this harness —
 * so a failure of either assigns no zone at all, with the reason, rather than a
 * zone the protocol does not name. A probe operation that did not run does the
 * same: an unmeasured write is not a clean one.
 */

export const ZONES = ["clean", "partial", "unreliable"] as const;
export type Zone = (typeof ZONES)[number];

export const zoneReadingSchema = z.strictObject({
  zone: z.enum(ZONES).nullable(),
  /** In the order found: operations, prior images, concurrency, lag, SIGINT. */
  reasons: z.array(z.string()),
});
export type ZoneReading = z.infer<typeof zoneReadingSchema>;

export interface ZoneInput {
  readonly operations: readonly OperationResult[];
  readonly images: readonly ImageCheck[];
  readonly concurrency: ConcurrencyResult;
  readonly lag: LagResult;
  readonly sigintDropped: boolean;
  /** Transactions the parser or decoder refused. Unread is unmeasured, not clean. */
  readonly decodeErrors: number;
}

export function assignZone(input: ZoneInput): ZoneReading {
  const unreliable: string[] = [];
  const partial: string[] = [];
  const unassigned: string[] = [];

  for (const op of input.operations) {
    const seen = `${op.id}: ${String(op.observedXids)} xid(s), ${String(op.observedRows)} row(s)`;
    const expected = `expected ${String(op.expectedXids)} xid(s), ${String(op.expectedRows)} row(s)`;
    if (op.verdict === "split") {
      partial.push(`${seen}, ${expected} — split`);
    } else if (op.verdict === "not-run") {
      unassigned.push(`${op.id} did not run as intended (${op.status}): ${op.detail}`);
    } else if (op.verdict !== "match" && op.verdict !== "unsupported") {
      unreliable.push(`${seen}, ${expected} — ${op.verdict}`);
    }
  }

  for (const check of input.images) {
    if (check.missingBefore > 0) {
      unreliable.push(`${String(check.missingBefore)} UPDATE/DELETE with no prior row under FULL`);
    }
    if (check.mismatches.length > 0) {
      unreliable.push(
        `${String(check.mismatches.length)} prior row(s) disagree with the row as last known`,
      );
    }
  }

  const c = input.concurrency;
  const listed = (label: string, items: readonly unknown[], into: string[]): void => {
    if (items.length > 0) {
      into.push(`concurrency: ${String(items.length)} ${label}`);
    }
  };
  listed("merged xid(s)", c.merged, unreliable);
  listed("committed transaction(s) lost", c.lost, unreliable);
  listed("failed transaction(s) decoded", c.phantom, unreliable);
  listed("transaction(s) with a different row count decoded", c.rowMismatches, unreliable);
  listed(
    "table total(s) disagreeing with count(*)",
    c.totals.filter((t) => t.decoded !== t.counted),
    unreliable,
  );
  listed("split transaction(s)", c.split, partial);
  listed("round(s) decoded out of worker order", c.orderViolations, partial);

  if (input.decodeErrors > 0) {
    unassigned.push(
      `${String(input.decodeErrors)} transaction(s) could not be decoded — unread is unmeasured`,
    );
  }
  if (!input.lag.fell) {
    unassigned.push(
      "retention did not fall once consumed — a condition of clean that §10 assigns to no other zone",
    );
  }
  if (!input.sigintDropped) {
    unassigned.push(
      "the slot survived SIGINT — a condition of clean that §10 assigns to no other zone",
    );
  }

  if (unreliable.length > 0) {
    return { zone: "unreliable", reasons: unreliable };
  }
  if (unassigned.length > 0) {
    return { zone: null, reasons: [...unassigned, ...partial] };
  }
  return partial.length > 0
    ? { zone: "partial", reasons: partial }
    : { zone: "clean", reasons: [] };
}

/** E4's verdict across targets: the worse zone, and no verdict while any target has none. */
export function worseZone(a: Zone | null, b: Zone | null): Zone | null {
  if (a === null || b === null) {
    return null;
  }
  return ZONES.indexOf(a) >= ZONES.indexOf(b) ? a : b;
}
