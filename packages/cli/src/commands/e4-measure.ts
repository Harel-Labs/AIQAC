import {
  decodeTransaction,
  frameTransactions,
  type DecodedTransaction,
  type DecodingCatalog,
  type Vocabulary,
} from "@qarth/capture";
import {
  checkPriorImages,
  concurrencyReportSchema,
  countToast,
  countUntagged,
  evaluateConcurrency,
  evaluateOperations,
  indexByTag,
  runCapturePass,
  unexpectedGroups,
  writesReportSchema,
  type DecodeError,
  type E4Body,
  type KnownWrite,
  type WritesReport,
} from "@qarth/e4";
import {
  readChildCounts,
  readTableCounts,
  readTableRows,
  redactPaths,
  type CatalogTable,
  type DecodedRow,
  type Slot,
} from "@qarth/sandbox";
import type { ProbeRunner } from "#src/commands/e4-probe.ts";
import { setupStep } from "#src/commands/e4-setup.ts";

/** §04, §05 and §08: the probe writes, the slot is read, and the reads are judged. */

type Measured = Extract<E4Body, { outcome: "measured" }>;

export interface MeasureContext {
  readonly files: readonly string[];
  readonly service: string;
  readonly catalog: readonly CatalogTable[];
  readonly vocabulary: Vocabulary;
  readonly probe: ProbeRunner;
  readonly slot: Slot;
  readonly known: readonly KnownWrite[];
}

export function decodingCatalogOf(catalog: readonly CatalogTable[]): DecodingCatalog {
  return new Map(
    catalog.map((t) => [t.table, { columns: t.columns, replicaFull: t.replicaIdentity === "f" }]),
  );
}

export function primaryKeysOf(
  catalog: readonly CatalogTable[],
): ReadonlyMap<string, readonly string[]> {
  return new Map(
    catalog.filter((t) => t.primaryKey.length > 0).map((t) => [t.table, t.primaryKey]),
  );
}

/** A framing error means the stream itself is unreadable and throws; one bad transaction is recorded and skipped. */
function decode(
  rows: readonly DecodedRow[],
  catalog: DecodingCatalog,
): { transactions: DecodedTransaction[]; errors: DecodeError[] } {
  const transactions: DecodedTransaction[] = [];
  const errors: DecodeError[] = [];
  for (const framed of frameTransactions(rows)) {
    try {
      transactions.push(decodeTransaction(framed, catalog));
    } catch (error) {
      const name = error instanceof Error ? error.name : "unknown";
      const message = error instanceof Error ? error.message : String(error);
      errors.push({ xid: framed.xid, error: name, message: message.slice(0, 300) });
    }
  }
  return { transactions, errors };
}

function tablesOf(
  catalog: readonly CatalogTable[],
): { table: string; columns: readonly string[] }[] {
  return catalog.map((t) => ({ table: t.table, columns: t.columns }));
}

function edgesOf(vocabulary: Vocabulary): { childTable: string; childColumn: string }[] {
  return vocabulary.elements.flatMap((e) =>
    e.kind === "relational" && e.subkind === "fk_cardinality"
      ? [{ childTable: e.childTable, childColumn: e.childColumn }]
      : [],
  );
}

export interface WritesMeasurement {
  readonly report: WritesReport;
  readonly writes: Measured["writes"];
  readonly capture: Measured["capture"];
}

export async function measureWrites(ctx: MeasureContext): Promise<WritesMeasurement> {
  const { files, service, catalog } = ctx;
  const edges = edgesOf(ctx.vocabulary);
  // Taken after the slot exists and before anything writes (§03 step 6).
  const baselineRows = await setupStep("baseline", () =>
    readTableRows(files, service, tablesOf(catalog)),
  );
  const baselineCounts = await setupStep("baseline", () => readChildCounts(files, service, edges));

  await setupStep("probe-run", () => ctx.probe.phase(["writes"]));
  const raw = await setupStep("probe-run", () =>
    ctx.probe.report("writes.json", writesReportSchema),
  );
  const report = {
    ...raw,
    operations: raw.operations.map((o) => ({ ...o, detail: redactPaths(o.detail) })),
  };

  const { transactions, errors } = decode(await ctx.slot.consume(), decodingCatalogOf(catalog));
  const index = indexByTag(transactions);
  const ids = new Set(ctx.known.map((w) => w.id));
  const freshRows = await readTableRows(files, service, tablesOf(catalog));
  const freshCounts = await readChildCounts(files, service, edges);

  return {
    report,
    writes: {
      operations: evaluateOperations(ctx.known, report.operations, index),
      untagged: countUntagged(index),
      ambiguous: index.ambiguous.length,
      unexpectedGroups: unexpectedGroups(index, (g) => ids.has(g)),
      toast: countToast(transactions),
      images: checkPriorImages(transactions, baselineRows, primaryKeysOf(catalog)),
      decodeErrors: errors,
    },
    capture: runCapturePass({
      vocabulary: ctx.vocabulary,
      baselineCounts,
      baselineRows,
      transactions,
      freshCounts,
      freshRows,
    }),
  };
}

export async function measureConcurrency(
  ctx: MeasureContext,
  rounds: number,
): Promise<Measured["concurrency"]> {
  const { files, service, catalog } = ctx;
  const tables = catalog.map((t) => t.table);
  const rowsBefore = await readTableRows(files, service, tablesOf(catalog));
  const countsBefore = await readTableCounts(files, service, tables);

  await setupStep("probe-run", () => ctx.probe.phase(["concurrency", rounds], 1_800_000));
  const raw = await setupStep("probe-run", () =>
    ctx.probe.report("concurrency.json", concurrencyReportSchema),
  );
  const report = {
    ...raw,
    transactions: raw.transactions.map((t) => ({ ...t, detail: redactPaths(t.detail) })),
  };

  const { transactions, errors } = decode(await ctx.slot.consume(), decodingCatalogOf(catalog));
  const index = indexByTag(transactions);
  const countsAfter = await readTableCounts(files, service, tables);
  return {
    result: evaluateConcurrency(report, transactions, index, countsBefore, countsAfter),
    untagged: countUntagged(index),
    images: checkPriorImages(transactions, rowsBefore, primaryKeysOf(catalog)),
    decodeErrors: errors,
  };
}
