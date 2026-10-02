import { z } from "zod";

/**
 * E4 protocol §04, as data. Written before any probe ran.
 *
 * An expectation is a hypothesis and a mismatch is a result, so nothing here is
 * ever adjusted to fit what a run produced. W9 is split in two because the
 * protocol names two forms and each gets its own verdict.
 */

export const EXPECTED_XIDS = ["one", "per-call", "none"] as const;
export type ExpectedXids = (typeof EXPECTED_XIDS)[number];

export interface KnownWrite {
  readonly id: string;
  readonly xids: ExpectedXids;
  readonly operation: string;
  /** The only target this write applies to, or null for every target. */
  readonly only: string | null;
}

export const KNOWN_WRITES: readonly KnownWrite[] = [
  { id: "W1", xids: "one", operation: "single insert", only: null },
  { id: "W2", xids: "one", operation: "update of an enum column", only: null },
  { id: "W3", xids: "one", operation: "delete", only: null },
  {
    id: "W4",
    xids: "one",
    operation: "nested create: a parent and N children in one call",
    only: null,
  },
  { id: "W5", xids: "one", operation: "$transaction([...]) batch", only: null },
  {
    id: "W6",
    xids: "one",
    operation: "interactive $transaction that reads and then writes",
    only: null,
  },
  {
    id: "W7",
    xids: "per-call",
    operation: "the same writes as sequential awaits, no transaction",
    only: null,
  },
  { id: "W8", xids: "one", operation: "createMany", only: null },
  {
    id: "W9a",
    xids: "one",
    operation: "a write through the Kysely extension, alone",
    only: "documenso",
  },
  {
    id: "W9b",
    xids: "one",
    operation: "a Kysely write inside an interactive transaction",
    only: "documenso",
  },
  {
    id: "W10",
    xids: "none",
    operation: "an interactive transaction that throws after writing",
    only: null,
  },
  {
    id: "W11",
    xids: "one",
    operation: "an update leaving a large TOASTed column unchanged",
    only: null,
  },
  { id: "W12", xids: "one", operation: "a child row re-parented to another parent", only: null },
];

export function knownWritesFor(target: string): readonly KnownWrite[] {
  return KNOWN_WRITES.filter((w) => w.only === null || w.only === target);
}

const count = z.number().int().nonnegative();
const positive = z.number().int().positive();

export const OPERATION_STATUSES = ["ran", "threw-as-expected", "unsupported", "failed"] as const;

/** What the probe says it did. Parsed, never trusted to have matched anything. */
export const operationReportSchema = z.strictObject({
  id: z.string().regex(/^W\d+[a-z]?$/),
  status: z.enum(OPERATION_STATUSES),
  /** Awaited ORM calls — the denominator for `per-call`. */
  calls: count,
  /** Row-level writes issued, cascades excluded. */
  rows: count,
  detail: z.string(),
});
export type OperationReport = z.infer<typeof operationReportSchema>;

export const writesReportSchema = z.strictObject({
  target: z.string().min(1),
  node: z.string().min(1),
  cpus: positive,
  poolSize: positive,
  versions: z.record(z.string(), z.string()),
  operations: z.array(operationReportSchema),
});
export type WritesReport = z.infer<typeof writesReportSchema>;

export const concurrencyReportSchema = z.strictObject({
  workers: positive,
  rounds: positive,
  transactions: z.array(
    z.strictObject({
      worker: count,
      round: count,
      group: z.string().regex(/^C\d+\.\d+$/),
      status: z.enum(["committed", "failed"]),
      rows: count,
      detail: z.string(),
    }),
  ),
});
export type ConcurrencyReport = z.infer<typeof concurrencyReportSchema>;

export const bulkReportSchema = z.strictObject({ batch: count, rows: count });
export type BulkReport = z.infer<typeof bulkReportSchema>;
