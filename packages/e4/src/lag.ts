import { z } from "zod";

/**
 * §06: WAL a slot holds while its consumer does not advance.
 *
 * Retention is a server measurement and varies with row size, checkpoint timing
 * and whatever else wrote in between, which is why `e4.json` is run-tier. The
 * number recorded is the slope across the samples, not any single reading.
 */

const count = z.number().int().nonnegative();

export const lagSampleSchema = z.strictObject({
  /** Rows written since the first sample. */
  rows: count,
  retainedBytes: z.number().int(),
  walStatus: z.string().nullable(),
  safeWalSize: z.number().int().nullable(),
});
export type LagSample = z.infer<typeof lagSampleSchema>;

export const lagResultSchema = z.strictObject({
  /** sort key: rows ascending. */
  samples: z.array(lagSampleSchema),
  /** After consuming, checkpointing, and consuming again. */
  consumed: lagSampleSchema,
  bytesPer1kWrites: z.number().int(),
  fell: z.boolean(),
});
export type LagResult = z.infer<typeof lagResultSchema>;

export function evaluateLag(samples: readonly LagSample[], consumed: LagSample): LagResult {
  const ordered = [...samples].sort((a, b) => a.rows - b.rows);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const span = first === undefined || last === undefined ? 0 : last.rows - first.rows;
  const bytesPer1kWrites =
    first === undefined || last === undefined || span === 0
      ? 0
      : Math.round(((last.retainedBytes - first.retainedBytes) * 1000) / span);
  return {
    samples: ordered,
    consumed,
    bytesPer1kWrites,
    fell: last !== undefined && consumed.retainedBytes < last.retainedBytes,
  };
}
