import type { Row, RowChange } from "#src/row.ts";
import { parseTestDecodingLine, type ChangeLine, type DecodedColumn, type QualifiedTable } from "#src/test-decoding.ts";

/**
 * Decoded lines → transactions → `RowChange`s.
 *
 * Two facts about `test_decoding` shape the images, both measured on
 * postgres:15 and both in the fixture:
 *
 * - A prior-row image omits NULL columns. The plugin prints old tuples with
 *   `skip_nulls`, under REPLICA IDENTITY FULL as much as under DEFAULT. So for a
 *   FULL table an absent column in a prior row *is* NULL, and is filled as one.
 *   For any other table the prior row is the key alone, and absent means unknown
 *   — nothing is filled, and capture refuses to read a column that is not there.
 * - An unchanged, out-of-line TOASTed value arrives in the new tuple as
 *   `unchanged-toast-datum`. Under FULL the prior row carries it detoasted, so it
 *   is copied across. Without one it stays absent, and is reported.
 *
 * Only `public` is read: that is what the catalog, the alphabet and replica
 * identity cover.
 */

export interface DecodingTable {
  /** Every column, from the catalog of the database being decoded. */
  readonly columns: readonly string[];
  readonly replicaFull: boolean;
}

/** Keyed by table name in `public`. */
export type DecodingCatalog = ReadonlyMap<string, DecodingTable>;

/** One row from `pg_logical_slot_*_changes`, structurally. */
export interface SlotRow {
  readonly xid: string;
  readonly data: string;
}

export type FramedLine = ChangeLine | { readonly kind: "truncate"; readonly tables: readonly QualifiedTable[] };

export interface FramedTransaction {
  readonly xid: string;
  readonly lines: readonly FramedLine[];
}

export interface ToastNote {
  readonly table: string;
  readonly column: string;
  /** False: no prior image carried the value, so the column is absent from the new row. */
  readonly resolved: boolean;
}

export interface DecodedTransaction {
  readonly xid: string;
  readonly changes: readonly RowChange[];
  readonly toast: readonly ToastNote[];
}

export class DecodingFramingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecodingFramingError";
  }
}

export class UnsupportedDecodingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedDecodingError";
  }
}

export function frameTransactions(rows: readonly SlotRow[]): FramedTransaction[] {
  const transactions: FramedTransaction[] = [];
  let open: { xid: string; lines: FramedLine[] } | null = null;
  for (const row of rows) {
    const line = parseTestDecodingLine(row.data);
    if (line.kind === "begin") {
      if (open !== null) {
        throw new DecodingFramingError(`BEGIN ${line.xid} inside open transaction ${open.xid}`);
      }
      open = { xid: line.xid, lines: [] };
    } else if (open === null) {
      throw new DecodingFramingError(`${line.kind} outside any transaction (slot xid ${row.xid})`);
    } else if (line.kind === "commit") {
      if (line.xid !== open.xid) {
        throw new DecodingFramingError(`COMMIT ${line.xid} closes open transaction ${open.xid}`);
      }
      transactions.push(open);
      open = null;
    } else {
      open.lines.push(line);
    }
    if (open !== null && row.xid !== open.xid) {
      throw new DecodingFramingError(`slot row xid ${row.xid} inside transaction ${open.xid}`);
    }
  }
  if (open !== null) {
    throw new DecodingFramingError(`transaction ${open.xid} has no COMMIT`);
  }
  return transactions;
}

function present(columns: readonly DecodedColumn[]): Map<string, string | null> {
  const values = new Map<string, string | null>();
  for (const column of columns) {
    if (column.value.kind !== "unchanged-toast") {
      values.set(column.name, column.value.kind === "null" ? null : column.value.text);
    }
  }
  return values;
}

function priorImage(columns: readonly DecodedColumn[], table: DecodingTable): Row {
  const values = present(columns);
  if (table.replicaFull) {
    for (const column of table.columns) {
      if (!values.has(column)) {
        values.set(column, null);
      }
    }
  }
  return Object.fromEntries(values);
}

export function decodeTransaction(transaction: FramedTransaction, catalog: DecodingCatalog): DecodedTransaction {
  const changes: RowChange[] = [];
  const toast: ToastNote[] = [];
  for (const line of transaction.lines) {
    if (line.kind === "truncate") {
      throw new UnsupportedDecodingError(
        `TRUNCATE of ${line.tables.map((t) => t.table).join(", ")} in ${transaction.xid} carries no prior rows to fold`,
      );
    }
    const table = line.schema === "public" ? catalog.get(line.table) : undefined;
    if (table === undefined) {
      throw new UnsupportedDecodingError(`${line.schema}.${line.table} is not a catalogued public table`);
    }

    const before = line.old === null ? null : priorImage(line.old, table);
    let after: Row | null = null;
    if (line.new !== null) {
      const values = present(line.new);
      for (const column of line.new) {
        if (column.value.kind === "unchanged-toast") {
          const carried = before !== null && Object.hasOwn(before, column.name) ? before[column.name] : undefined;
          if (carried !== undefined && carried !== null) {
            values.set(column.name, carried);
          }
          toast.push({ table: line.table, column: column.name, resolved: values.has(column.name) });
        }
      }
      after = Object.fromEntries(values);
    }
    changes.push({ txId: transaction.xid, table: line.table, op: line.op, before, after });
  }
  return { xid: transaction.xid, changes, toast };
}
